//! Network sharing is opt-in, scoped to one open desktop window, and never persisted.
use serde::{Deserialize, Serialize};
use std::{net::SocketAddr, sync::Arc, time::Duration};
use tauri::Manager;
use termexo_relay_protocol::secret::random_base64url;
use tokio::{net::TcpStream, time::timeout};
use tokio_util::sync::CancellationToken;

use super::{probe, store, window, RemoteHostManager, RemoteHostsSnapshot};
use crate::config::CredentialStore;
use crate::remote::agent_network::{proxy::Proxy, Link, Reply, CLIENT};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Mode {
    #[default]
    Off,
    Direct,
    Proxy,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRequest {
    host_id: String,
    url: String,
    mode: Mode,
    port: Option<u16>,
    #[serde(default)]
    wait_for_window: bool,
}

#[derive(Default, Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    mode: Mode,
    port: Option<u16>,
    connecting: bool,
    error: Option<&'static str>,
}

pub(super) struct NetworkWindow {
    pub id: String,
    pub status: NetworkStatus,
    stop: CancellationToken,
}

impl NetworkWindow {
    pub(super) fn new(id: String) -> Self {
        Self {
            id,
            status: NetworkStatus::default(),
            stop: CancellationToken::new(),
        }
    }

    fn stop(&mut self) {
        self.stop.cancel();
        self.status = NetworkStatus::default();
    }
}

impl Drop for NetworkWindow {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

struct Job {
    host_id: String,
    window: String,
    target: store::NormalizedHostUrl,
    token: String,
    upstream: Option<SocketAddr>,
    wait_for_window: bool,
    stop: CancellationToken,
}

impl RemoteHostManager {
    pub async fn set_network(
        self: &Arc<Self>,
        request: NetworkRequest,
    ) -> Result<RemoteHostsSnapshot, String> {
        let mut state = self.state.lock().await;
        if request.mode == Mode::Off {
            if let Some(window) = state.network_windows.get_mut(&request.host_id) {
                window.stop();
            }
        } else {
            let host = state
                .hosts
                .iter()
                .find(|h| h.id == request.host_id && h.url == request.url)
                .ok_or("主机地址已变更，请重新打开。")?;
            let target = host.target()?;
            if !target.secure || host.read_only || !window::is_window_open(&self.app, &host.id) {
                return Err("请先以控制权限打开 HTTPS 远程工作台。".into());
            }
            let token = store::read_token(&self.app.state::<CredentialStore>(), &host.id)?
                .ok_or("请重新填写访问令牌。")?;
            let upstream = match request.mode {
                Mode::Proxy => {
                    let port = request
                        .port
                        .filter(|p| *p != 0)
                        .ok_or("请输入有效的本机代理端口。")?;
                    Some(SocketAddr::from(([127, 0, 0, 1], port)))
                }
                _ => None,
            };
            let window = state
                .network_windows
                .get_mut(&request.host_id)
                .ok_or("请重新打开 Termexo Server 工作台。")?;
            if window.status.mode != Mode::Off {
                return Err("请先停止当前共享。".into());
            }
            window.stop = CancellationToken::new();
            window.status = NetworkStatus {
                mode: request.mode,
                port: upstream.map(|a| a.port()),
                connecting: true,
                error: None,
            };
            let job = Job {
                host_id: request.host_id,
                window: window.id.clone(),
                target,
                token,
                upstream,
                wait_for_window: request.wait_for_window,
                stop: window.stop.clone(),
            };
            let manager = self.clone();
            tauri::async_runtime::spawn(async move { job.run(manager).await });
        }
        let snapshot = self.build_snapshot(&state);
        drop(state);
        self.emit_snapshot(&snapshot);
        Ok(snapshot)
    }
}

impl Job {
    async fn run(self, manager: Arc<RemoteHostManager>) {
        tokio::select! {
            biased;
            _ = self.stop.cancelled() => {},
            result = timeout(Duration::from_secs(25), self.connect_when_ready()) => {
                let error = match result {
                    Ok(Ok((proxy, link))) => {
                        if !self.update(&manager, None).await { return; }
                        tokio::select! {
                            biased;
                            _ = self.stop.cancelled() => return,
                            _ = proxy.run(link) => "disconnected",
                        }
                    }
                    Ok(Err(reason)) => reason,
                    Err(_) => "connection",
                };
                if self.update(&manager, Some(error)).await && self.wait_for_window && error != "disconnected" {
                    if let Some(main) = manager.app.get_webview_window("main") {
                        let _ = main.set_focus();
                    }
                }
            }
        }
    }

    async fn update(&self, manager: &RemoteHostManager, error: Option<&'static str>) -> bool {
        let mut state = manager.state.lock().await;
        let Some(window) = state.network_windows.get_mut(&self.host_id) else {
            return false;
        };
        if window.id != self.window || self.stop.is_cancelled() {
            return false;
        }
        if error.is_some() {
            window.status = NetworkStatus {
                error,
                ..Default::default()
            };
        } else {
            window.status.connecting = false;
        }
        let snapshot = manager.build_snapshot(&state);
        drop(state);
        manager.emit_snapshot(&snapshot);
        true
    }

    // The WebView's first authenticated connection may race the native offer.
    // Retry ONLY that explicit "not registered yet" reply. Never restart a lost lease.
    async fn connect_when_ready(&self) -> Result<(Proxy, Link<probe::Socket>), &'static str> {
        if self.wait_for_window {
            for ms in [200, 400, 800, 1200, 1800, 2400] {
                match self.connect().await {
                    Err("window") => tokio::time::sleep(Duration::from_millis(ms)).await,
                    result => return result,
                }
            }
        }
        self.connect().await
    }

    async fn connect(&self) -> Result<(Proxy, Link<probe::Socket>), &'static str> {
        if let Some(addr) = self.upstream {
            timeout(Duration::from_secs(3), TcpStream::connect(addr))
                .await
                .map_err(|_| "localProxy")?
                .map_err(|_| "localProxy")?;
        }
        let session = probe::authenticate_as(&self.target, &self.token, CLIENT)
            .await
            .map_err(|_| "connection")?;
        if session.read_only || !session.headless {
            return Err("connection");
        }
        let mut link = Link::new(
            session.socket,
            session.opener.ok_or("connection")?,
            session.sealer.ok_or("connection")?,
        );
        let password = random_base64url(18).map_err(|_| "connection")?;
        match link
            .offer(&self.window, &password)
            .await
            .map_err(|_| "upgrade")?
        {
            Reply::Started => Ok((Proxy::new(self.upstream, &password), link)),
            Reply::Busy => Err("busy"),
            Reply::WindowClosed => Err("window"),
            Reply::Failed => Err("connection"),
        }
    }
}
