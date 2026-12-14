//! Ephemeral, single-terminal credentials. Secrets are used only for proofs
//! in the v2 handshake. A successful proof replaces the credential with a new
//! one delivered inside the sealed ready frame for this tab's reconnections.
use super::{
    relay::RelayLinkState, token::generate_token, RemoteAccessManager, RemoteAccessStatus,
};
use crate::pty::mail::MailTerminal;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime};
use termexo_relay_protocol::secret::random_base64url;

pub(crate) const MINUTES: u64 = 15;
const MAX_LINKS: usize = 64;
const INVALID: &str = "link_expired";

#[derive(Clone)]
pub(crate) struct Target {
    pub terminal: MailTerminal,
    pub workspace: String,
    pub name: String,
    pub agent: String,
}

// Check elapsed time and wall time. The monotonic clock can pause while
// a laptop sleeps, and setting the wall clock back must not extend a lease.
#[derive(Clone, Copy)]
struct Deadline {
    monotonic: Instant,
    wall: SystemTime,
}
impl Deadline {
    fn new() -> Self {
        let ttl = Duration::from_secs(MINUTES * 60);
        Self {
            monotonic: Instant::now() + ttl,
            wall: SystemTime::now() + ttl,
        }
    }
    fn remaining(self) -> Duration {
        self.monotonic
            .saturating_duration_since(Instant::now())
            .min(
                self.wall
                    .duration_since(SystemTime::now())
                    .unwrap_or_default(),
            )
    }
}

struct Entry {
    id: String,
    secret: String,
    expires: Deadline,
    target: Target,
    // The registry alone holds the strong reference. Revocation invalidates
    // authenticated sessions too, even if the browser still has a live socket.
    lease: Arc<()>,
}

#[derive(Default)]
pub(crate) struct Registry(Mutex<VecDeque<Entry>>);

pub(crate) struct Link {
    pub id: String,
    pub url: String,
}

pub(crate) struct Session {
    target: Target,
    expires: Deadline,
    lease: Weak<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Ready {
    resume: String,
    remaining_ms: u64,
    workspace: String,
    terminal: String,
    agent: String,
}

impl std::fmt::Debug for Ready {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Ready(<redacted>)")
    }
}

impl Registry {
    pub(crate) fn clear(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }

    pub(crate) fn revoke(&self, id: &str) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|e| e.id != id);
    }

    fn issue(&self, base: &str, target: Target) -> Option<Link> {
        if !target.terminal.live() {
            return None;
        }
        let secret = generate_token().ok()?;
        let id = random_base64url(16).ok()?;
        let url = format!("{base}#mail={id}.{secret}");
        let mut entries = self.0.lock().ok()?;
        entries.retain(|e| !e.expires.remaining().is_zero() && e.target.terminal.live());
        while entries.len() >= MAX_LINKS {
            entries.pop_front();
        }
        entries.push_back(Entry {
            id: id.clone(),
            secret,
            target,
            expires: Deadline::new(),
            lease: Arc::new(()),
        });
        Some(Link { id, url })
    }

    pub(super) fn authenticate<T>(
        &self,
        id: &str,
        verify: impl FnOnce(&str) -> Option<T>,
    ) -> Option<(T, Session, Ready)> {
        if id.len() != 22 {
            return None;
        }
        let mut entries = self.0.lock().ok()?;
        let entry = entries.iter_mut().find(|e| e.id == id)?;
        let remaining_ms = entry.expires.remaining().as_millis() as u64;
        if remaining_ms == 0 || !entry.target.terminal.live() {
            return None;
        }
        let keys = verify(&entry.secret)?;
        entry.secret = generate_token().ok()?;
        entry.lease = Arc::new(());
        let session = Session {
            target: entry.target.clone(),
            expires: entry.expires,
            lease: Arc::downgrade(&entry.lease),
        };
        let ready = Ready {
            resume: entry.secret.clone(),
            remaining_ms,
            workspace: entry.target.workspace.clone(),
            terminal: entry.target.name.clone(),
            agent: entry.target.agent.clone(),
        };
        Some((keys, session, ready))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    action: String,
    #[serde(default)]
    text: String,
}

impl Session {
    pub(super) fn valid(&self) -> bool {
        self.lease.strong_count() != 0
            && !self.expires.remaining().is_zero()
            && self.target.terminal.live()
    }

    /// This is the entire command surface for a link. No application bridge,
    /// terminal id parameter, event subscription or access to other terminals.
    pub(super) fn invoke(&self, command: &str, args: Value) -> Result<Value, &'static str> {
        if !self.valid() {
            return Err(INVALID);
        }
        match command {
            "mail_screen" => {
                let screen = self
                    .target
                    .terminal
                    .screen(args.get("since").and_then(Value::as_u64))?;
                if !self.valid() {
                    return Err(INVALID);
                }
                Ok(json!(screen))
            }
            "mail_reply" => {
                let reply: Reply = serde_json::from_value(args).map_err(|_| "invalid_reply")?;
                self.target.terminal.reply(
                    &reply.action,
                    &reply.text,
                    &self.target.agent,
                    || self.valid(),
                )?;
                Ok(Value::Null)
            }
            _ => Err("link_forbidden"),
        }
    }
}

impl RemoteAccessManager {
    pub(crate) fn revoke_mail_links(&self) {
        self.auth.mail.clear();
    }
    pub(crate) fn revoke_mail_link(&self, link: &Link) {
        self.auth.mail.revoke(&link.id);
    }
    pub(crate) async fn mail_origin(&self) -> Option<String> {
        origin(&self.status().await)
    }

    pub(crate) async fn mail_link(&self, target: Target) -> Option<Link> {
        let state = self.state.lock().await;
        let origin = origin(&self.snapshot(&state))?;
        self.auth.mail.issue(&origin, target)
    }
}

fn origin(status: &RemoteAccessStatus) -> Option<String> {
    let settings = &status.settings;
    // Only use the configured HTTPS origin. A relay can advertise additional
    // addresses, but those must never choose the destination of a mail secret.
    if settings.relay.enabled
        && matches!(status.relay.state, RelayLinkState::Connected)
        && settings.relay.url.starts_with("https://")
    {
        if let Some(id) = status.relay.device_id.as_ref().filter(|id| {
            !id.is_empty()
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        }) {
            return Some(format!(
                "{}/d/{id}/",
                settings.relay.url.trim_end_matches('/')
            ));
        }
    }
    if !settings.enabled || !settings.tls || !status.running {
        return None;
    }
    let mut address = settings.bind_address.parse::<Ipv4Addr>().ok()?;
    if address.is_unspecified() {
        address = status
            .addresses
            .iter()
            .filter(|a| !a.loopback)
            .filter_map(|a| {
                a.address
                    .parse::<Ipv4Addr>()
                    .ok()
                    .map(|ip| (ip, a.interface_name.to_ascii_lowercase()))
            })
            .filter(|(ip, _)| !ip.is_link_local() && !ip.is_loopback() && !ip.is_unspecified())
            .min_by_key(|(ip, name)| {
                (
                    [
                        "docker",
                        "wsl",
                        "vmware",
                        "vbox",
                        "vethernet",
                        "virbr",
                        "veth",
                    ]
                    .iter()
                    .any(|s| name.contains(s)),
                    !ip.is_private(),
                    *ip,
                )
            })?
            .0;
    }
    if address.is_loopback() || address.is_link_local() {
        return None;
    }
    Some(format!("https://{address}:{}/", settings.port))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::token::RemoteAuth;
    use crate::remote::{relay::RelayStatus, settings::RemoteAccessSettings, RemoteAccessAddress};

    fn status() -> RemoteAccessStatus {
        RemoteAccessStatus {
            running: true,
            error: None,
            token: "LONG_LIVED".into(),
            read_only_token: "VIEW_ONLY".into(),
            connected_clients: 0,
            addresses: vec![
                RemoteAccessAddress {
                    address: "127.0.0.1".into(),
                    interface_name: "lo".into(),
                    loopback: true,
                },
                RemoteAccessAddress {
                    address: "172.17.0.1".into(),
                    interface_name: "docker0".into(),
                    loopback: false,
                },
                RemoteAccessAddress {
                    address: "192.168.1.20".into(),
                    interface_name: "Wi-Fi".into(),
                    loopback: false,
                },
            ],
            relay: RelayStatus::default(),
            settings: RemoteAccessSettings {
                enabled: true,
                bind_address: "0.0.0.0".into(),
                port: 7420,
                tls: true,
                ..Default::default()
            },
        }
    }
    #[test]
    fn chooses_only_reachable_encrypted_addresses_and_uses_the_configured_relay() {
        let mut s = status();
        assert_eq!(origin(&s).as_deref(), Some("https://192.168.1.20:7420/"));
        s.settings.bind_address = "10.1.2.3".into();
        assert_eq!(origin(&s).as_deref(), Some("https://10.1.2.3:7420/"));
        s.settings.tls = false;
        assert!(origin(&s).is_none());
        s.settings.tls = true;
        s.settings.bind_address = "127.0.0.1".into();
        assert!(origin(&s).is_none());
        s.running = false;
        s.settings.enabled = false;
        s.settings.relay.enabled = true;
        s.settings.relay.url = "https://relay.example.org:9443".into();
        s.relay.device_id = Some("device_1-x".into());
        assert!(origin(&s).is_none());
        s.relay.state = RelayLinkState::Connected;
        assert_eq!(
            origin(&s).as_deref(),
            Some("https://relay.example.org:9443/d/device_1-x/")
        );
        s.relay.device_id = Some("x/../../other".into());
        assert!(origin(&s).is_none());
        s.relay.state = RelayLinkState::Revoked;
        assert!(origin(&s).is_none());
    }

    fn target(terminal: MailTerminal) -> Target {
        Target {
            terminal,
            name: "CLI".into(),
            workspace: "work".into(),
            agent: "codex".into(),
        }
    }

    #[test]
    fn link_is_single_use_bound_to_a_launch_and_rotates_for_a_single_tab() {
        let (t, owner, input) = crate::pty::mail::fixture();
        let auth = RemoteAuth::new("LONG_LIVED".into());
        let store = &auth.mail;
        let link = store
            .issue("https://example.org/d/device/", target(t))
            .unwrap();
        assert!(!link.url.contains("LONG_LIVED"));
        let (base, secret) = link.url.split_once("#mail=").unwrap();
        assert_eq!(base, "https://example.org/d/device/");
        let (id, secret) = secret.split_once('.').unwrap();
        assert!(store.authenticate(id, |_| None::<()>).is_none());
        let (_, session, ready) = store
            .authenticate(id, |t| (t == secret).then_some(()))
            .unwrap();
        assert!(ready.remaining_ms <= MINUTES * 60_000);
        assert_ne!(ready.resume, secret);
        assert!(store
            .authenticate(id, |t| (t == secret).then_some(()))
            .is_none());
        for command in [
            "list_workspaces",
            "write_terminal",
            "email_notifications",
            "read_terminal_scrollback",
            "create_terminal",
            "agent_transfer",
            "get_remote_access_status",
        ] {
            assert!(session.invoke(command, Value::Null).is_err());
        }
        assert!(session
            .invoke(
                "mail_reply",
                json!({"action":"text","text":"oops","terminalId":"other"})
            )
            .is_err());
        assert!(input.lock().unwrap().is_empty());
        let screen = session.invoke("mail_screen", Value::Null).unwrap();
        assert!(screen["text"]
            .as_str()
            .unwrap()
            .contains("needs your input"));
        session
            .invoke("mail_reply", json!({"action":"text","text":"continue"}))
            .unwrap();
        assert_eq!(*input.lock().unwrap(), b"continue\r");
        let (_, second, _) = store
            .authenticate(id, |t| (t == ready.resume).then_some(()))
            .unwrap();
        assert!(!session.valid());
        assert!(second.valid());
        drop(owner);
        assert!(second
            .invoke("mail_reply", json!({"action":"enter"}))
            .is_err());
    }

    #[test]
    fn revocation_deadline_and_access_token_rotation_also_cut_off_live_sockets() {
        let (t, _owner, _) = crate::pty::mail::fixture();
        let auth = RemoteAuth::new("primary".into());
        for i in 0..4 {
            let link = auth
                .mail
                .issue("https://example.org/", target(t.clone()))
                .unwrap();
            let (_, mut session, _) = auth.mail.authenticate(&link.id, |_| Some(())).unwrap();
            match i {
                0 => auth.mail.revoke(&link.id),
                1 => auth.replace_token("next".into()),
                _ => {
                    if i == 2 {
                        session.expires.monotonic = Instant::now();
                    } else {
                        session.expires.wall = SystemTime::now();
                    }
                    auth.mail.0.lock().unwrap().front_mut().unwrap().expires = session.expires;
                }
            }
            assert!(!session.valid());
            assert!(auth.mail.authenticate(&link.id, |_| Some(())).is_none());
        }
    }
}

#[cfg(all(test, not(feature = "desktop")))]
mod socket_tests;
