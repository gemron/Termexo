//! Desktop-only, short-lived SSH onboarding for the standard OpenWrt procd installation.
mod package;
mod ssh;

use super::{
    generate_host_id, initial_status, now_millis, probe, store, window, CredentialStore,
    ManagerState, RemoteHost, RemoteHostHealth, RemoteHostManager, RemoteHostsSnapshot,
    WorkspaceDatabase,
};
use crate::remote::settings::normalized_fingerprint;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ssh::field;
use std::{net::Ipv4Addr, sync::Arc, time::Duration};
use tauri::Manager;
use tokio::{
    sync::Mutex,
    time::{timeout, Instant},
};

const INSPECT: &str = include_str!("inspect.sh");
const APPLY: &str = include_str!("apply.sh");
const INIT: &str = include_str!("../../../../deploy/openwrt/termexo");
const TTL: Duration = Duration::from_secs(240);

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Identify {
        ip: Ipv4Addr,
        port: u16,
    },
    Inspect {
        id: String,
        fingerprint: String,
        password: String,
    },
    Apply {
        id: String,
        create_project: bool,
    },
    Cancel {
        id: String,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "stage",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Reply {
    Key {
        id: String,
        fingerprint: String,
        known: bool,
    },
    Plan {
        id: String,
        #[serde(flatten)]
        plan: Plan,
    },
    Complete {
        snapshot: RemoteHostsSnapshot,
        host_id: String,
        backup: Option<String>,
    },
    Cancelled,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    arch: String,
    version: Option<String>,
    target_version: &'static str,
    operation: &'static str,
    free_mib: u64,
    project: String,
    busy: bool,
}

fn version(raw: &str) -> Result<[u32; 3], &'static str> {
    let mut parts = raw.split('.');
    let mut out = [0; 3];
    for slot in &mut out {
        let s = parts.next().ok_or("version")?;
        *slot = s.parse::<u32>().map_err(|_| "version")?;
        if s != slot.to_string() {
            return Err("version");
        }
    }
    if parts.next().is_some() {
        return Err("version");
    }
    Ok(out)
}

const MIN_FREE_MIB: u64 = 75;

impl Plan {
    fn read(data: &str) -> Result<Self, &'static str> {
        let arch = field(data, "ARCH")
            .filter(|a| matches!(*a, "aarch64" | "x86_64"))
            .ok_or("platform")?;
        let installed = field(data, "VERSION").ok_or("version")?;
        let operation = if installed == "none" {
            "install"
        } else if version(installed)? < version(package::VERSION)? {
            "upgrade"
        } else {
            "pair"
        };
        let project = field(data, "PROJECT")
            .filter(|s| matches!(*s, "ready" | "missing" | "blocked"))
            .ok_or("directory")?;
        let busy = match field(data, "BUSY") {
            Some("0") => false,
            Some("1") => true,
            _ => return Err("script"),
        };
        Ok(Self {
            arch: arch.into(),
            version: (installed != "none").then(|| installed.into()),
            operation,
            target_version: package::VERSION,
            free_mib: field(data, "FREE")
                .and_then(|v| v.parse::<u64>().ok())
                .ok_or("space")?
                / 1024,
            project: project.into(),
            busy,
        })
    }

    fn validate(&self, create: bool) -> Result<(), &'static str> {
        if create && self.project != "missing" {
            return Err("directory");
        }
        if self.operation != "pair" {
            if self.busy {
                return Err("busy");
            }
            if self.free_mib < MIN_FREE_MIB {
                return Err("space");
            }
        }
        Ok(())
    }

    // Only typed or strictly allowlisted fields may reach the shell.
    fn script(&self, ip: Ipv4Addr, create: bool, binary: &[u8], pin: &str) -> String {
        let apply = APPLY.replace("@INIT@", INIT.trim_end());
        let expected = self.version.as_deref().unwrap_or("none");
        let target = &self.arch;
        let action = self.operation;
        let create = if create { "yes" } else { "no" };
        let hash = Sha256::digest(binary);
        let release = package::VERSION;
        format!("addr={ip}\n{INSPECT}\nexpected={expected}\ntarget={target}\naction={action}\ncreate={create}\nhash={hash:x}\nrelease={release}\nexpected_pin={pin}\n{apply}")
    }
}

#[derive(Default)]
pub(super) struct Sessions(Mutex<Option<Session>>);
struct Session {
    id: String,
    ip: Ipv4Addr,
    client: ssh::Client,
    fingerprint: String,
    expires: Instant,
    inspected: Option<(Plan, Option<RemoteHost>, String)>,
}

fn url(ip: Ipv4Addr) -> String {
    format!("https://{ip}:7420/")
}

fn saved_host(state: &ManagerState, ip: Ipv4Addr) -> Result<Option<RemoteHost>, &'static str> {
    let url = url(ip);
    let mut found = state.hosts.iter().filter(|h| h.url == url);
    let saved = found.next();
    if found.next().is_some() || saved.is_some_and(|h| h.read_only) {
        return Err("conflict");
    }
    Ok(saved.cloned())
}

impl RemoteHostManager {
    async fn check_setup_host(&self, ip: Ipv4Addr) -> Result<Option<RemoteHost>, &'static str> {
        let state = self.state.lock().await;
        let saved = saved_host(&state, ip)?;
        if let Some(h) = &saved {
            if window::is_window_open(&self.app, &h.id)
                || self.transfers.lock().await.contains_key(&h.id)
            {
                return Err("open");
            }
        }
        Ok(saved)
    }

    pub async fn setup_server(self: &Arc<Self>, request: Request) -> Result<Reply, &'static str> {
        let mut pending = self.setup.0.try_lock().map_err(|_| "locked")?;
        let id = match &request {
            Request::Identify { ip, port } => {
                *pending = None;
                self.check_setup_host(*ip).await?;
                let (client, key) = ssh::connect(*ip, *port).await?;
                let id = generate_host_id().map_err(|_| "connect")?;
                *pending = Some(Session {
                    id: id.clone(),
                    ip: *ip,
                    client,
                    fingerprint: key.fingerprint.clone(),
                    expires: Instant::now() + TTL,
                    inspected: None,
                });
                self.expire_setup(id.clone());
                return Ok(Reply::Key {
                    id,
                    fingerprint: key.fingerprint,
                    known: key.known,
                });
            }
            Request::Cancel { id } => {
                if pending.as_ref().is_some_and(|s| s.id == *id) {
                    *pending = None
                }
                return Ok(Reply::Cancelled);
            }
            Request::Inspect { id, .. } | Request::Apply { id, .. } => id.clone(),
        };
        if !pending.as_ref().is_some_and(|s| s.id == id) {
            return Err("stale");
        }
        let mut session = pending.take().ok_or("stale")?;
        if Instant::now() >= session.expires {
            return Err("stale");
        }
        let ip = session.ip;
        match request {
            Request::Inspect {
                fingerprint,
                password,
                ..
            } => {
                if session.inspected.is_some() || session.fingerprint != fingerprint {
                    return Err("changed");
                }
                ssh::authenticate(&mut session.client, password).await?;
                let info = timeout(
                    Duration::from_secs(30),
                    ssh::run(&session.client, format!("addr={ip}\n{INSPECT}"), None),
                )
                .await
                .map_err(|_| "connect")??;
                let plan = Plan::read(&info)?;
                let saved = self.check_setup_host(ip).await?;
                let pin = if plan.operation == "install" {
                    String::new()
                } else {
                    normalized_fingerprint(field(&info, "CURRENT_PIN").ok_or("cert")?)
                        .map_err(|_| "cert")?
                };
                if saved
                    .as_ref()
                    .and_then(|h| h.certificate_fingerprint.as_ref())
                    .is_some_and(|v| v != &pin)
                {
                    return Err("cert");
                }
                session.inspected = Some((plan.clone(), saved, pin));
                session.expires = Instant::now() + TTL;
                *pending = Some(session);
                self.expire_setup(id.clone());
                Ok(Reply::Plan { id, plan })
            }
            Request::Apply { create_project, .. } => {
                let (plan, saved, pin) = session.inspected.take().ok_or("stale")?;
                plan.validate(create_project)?;
                let payload = if plan.operation == "pair" {
                    None
                } else {
                    Some(package::download(&plan.arch).await?)
                };
                if self.check_setup_host(ip).await? != saved {
                    return Err("stale");
                }
                let script = plan.script(
                    ip,
                    create_project,
                    payload.as_deref().unwrap_or_default(),
                    &pin,
                );
                let output = timeout(
                    Duration::from_secs(240),
                    ssh::run(&session.client, script, payload.as_deref()),
                )
                .await
                .map_err(|_| "timeout")??;
                drop(session);
                self.save_pair(ip, saved, &pin, &output).await
            }
            _ => Err("stale"),
        }
    }

    fn expire_setup(self: &Arc<Self>, id: String) {
        let weak = Arc::downgrade(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(TTL).await;
            if let Some(manager) = weak.upgrade() {
                let mut pending = manager.setup.0.lock().await;
                if pending
                    .as_ref()
                    .is_some_and(|s| s.id == id && Instant::now() >= s.expires)
                {
                    *pending = None
                }
            }
        });
    }

    async fn save_pair(
        &self,
        ip: Ipv4Addr,
        saved: Option<RemoteHost>,
        expected_pin: &str,
        output: &str,
    ) -> Result<Reply, &'static str> {
        let pin =
            normalized_fingerprint(field(output, "PIN").ok_or("cert")?).map_err(|_| "cert")?;
        if !expected_pin.is_empty() && pin != expected_pin {
            return Err("cert");
        }
        let token = field(output, "TOKEN")
            .filter(|t| {
                !t.is_empty()
                    && t.len() <= 512
                    && t.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
            .ok_or("token")?;
        let mut target = store::normalize_host_url(&url(ip)).map_err(|_| "address")?;
        target.fingerprint = Some(pin.clone());
        let outcome = probe::probe_with_token(&target, token).await;
        if outcome.health != RemoteHostHealth::Online
            || outcome.headless != Some(true)
            || outcome.read_only != Some(false)
        {
            return Err("verify");
        }
        let mut state = self.state.lock().await;
        if saved_host(&state, ip)? != saved {
            return Err("stale");
        }
        let mut hosts = state.hosts.clone();
        let host_id = if let Some(host) = saved {
            if window::is_window_open(&self.app, &host.id)
                || self.transfers.lock().await.contains_key(&host.id)
            {
                return Err("open");
            }
            let current = hosts.iter_mut().find(|h| h.id == host.id).ok_or("stale")?;
            current.certificate_fingerprint = Some(pin);
            host.id
        } else {
            let id = generate_host_id().map_err(|_| "save")?;
            hosts.push(RemoteHost {
                id: id.clone(),
                name: ip.to_string(),
                kind: target.kind,
                url: url(ip),
                read_only: false,
                group: None,
                color: None,
                sort_order: hosts
                    .iter()
                    .map(|h| h.sort_order)
                    .max()
                    .map_or(0, |n| n.saturating_add(1)),
                created_at: now_millis(),
                last_connected_at: None,
                certificate_fingerprint: Some(pin),
            });
            id
        };
        let credentials = self.app.state::<CredentialStore>();
        let previous = store::read_token(&credentials, &host_id).map_err(|_| "save")?;
        store::write_token(&credentials, &host_id, token).map_err(|_| "save")?;
        if store::store_hosts(&self.app.state::<WorkspaceDatabase>(), &hosts).is_err() {
            if let Some(old) = previous {
                store::write_token(&credentials, &host_id, &old).map_err(|_| "save")?
            } else {
                store::delete_token(&credentials, &host_id)
            }
            return Err("save");
        }
        state.hosts = hosts;
        state
            .statuses
            .insert(host_id.clone(), initial_status(&host_id));
        drop(state);
        self.apply_probe_outcome(&host_id, &target, outcome).await;
        let backup = field(output, "BACKUP")
            .filter(|v| {
                v.strip_prefix("/opt/termexo/backup-")
                    .is_some_and(|suffix| {
                        !suffix.is_empty()
                            && suffix
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
                    })
            })
            .map(str::to_string);
        Ok(Reply::Complete {
            host_id,
            snapshot: self.snapshot().await,
            backup,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn inventory(v: &str) -> String {
        format!("ARCH=aarch64\nVERSION={v}\nPROJECT=missing\nFREE=81920\nBUSY=0\n")
    }
    #[test]
    fn upgrades_legacy_only_and_never_downgrades() {
        for (version, action) in [
            ("none", "install"),
            ("0.21.9", "upgrade"),
            ("0.27.0", "pair"),
            ("0.100.1", "pair"),
            ("1.0.0", "pair"),
        ] {
            assert_eq!(Plan::read(&inventory(version)).unwrap().operation, action);
        }
    }
    #[test]
    fn rejects_unsafe_or_ambiguous_inventory() {
        for input in [
            "0.27.0;echo",
            "v1.2",
            "01.2.3",
            "0.2.3-beta",
            "1.2.3.4",
            "1.2.+3",
        ] {
            assert!(Plan::read(&inventory(input)).is_err());
        }
        let mut plan = Plan::read(&inventory("0.21.9")).unwrap();
        plan.busy = true;
        assert_eq!(plan.validate(false), Err("busy"));
        plan.busy = false;
        plan.free_mib = 74;
        assert_eq!(plan.validate(false), Err("space"));
        plan.project = "blocked".into();
        assert_eq!(plan.validate(true), Err("directory"));
    }
    #[test]
    fn ipc_never_accepts_shell_commands_or_custom_packages() {
        assert!(serde_json::from_str::<Request>(
            r#"{"action":"apply","id":"a","createProject":true,"command":"x"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<Request>(
            r#"{"action":"apply","id":"a","createProject":true}"#
        )
        .is_ok());
        assert!(serde_json::from_str::<Request>(
            r#"{"action":"identify","ip":"1.2.3.4;id","port":22}"#
        )
        .is_err());
    }
}
