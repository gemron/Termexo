use super::{multiplexer, Link, Offer, Reply, MAX_STREAMS};
#[cfg(any(not(feature = "desktop"), test))]
use crate::network::{insert_no_proxy_env, insert_proxy_env};
use axum::extract::ws::WebSocket;
use std::collections::HashMap;
use std::future::poll_fn;
use std::sync::{Arc, Mutex};
use tokio::io::{copy_bidirectional, duplex, DuplexStream};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio_util::{compat::FuturesAsyncReadCompatExt, sync::CancellationToken};

#[cfg(any(not(feature = "desktop"), test))]
const BYPASS: &str = "localhost,127.0.0.1,::1,[::1]";

#[derive(Default)]
pub(crate) struct Registry {
    windows: Mutex<HashMap<String, Arc<CancellationToken>>>,
    proxy: Mutex<Option<String>>,
    active: watch::Sender<bool>,
}

/// A fresh workbench connection supersedes the previous one, even on page reload.
/// Dropping the old guard must not unregister its replacement.
pub(crate) struct Window<'a> {
    registry: &'a Registry,
    id: &'a str,
    closed: Arc<CancellationToken>,
}

impl Drop for Window<'_> {
    fn drop(&mut self) {
        self.closed.cancel();
        let mut windows = self.registry.windows.lock().unwrap();
        if windows
            .get(self.id)
            .is_some_and(|c| Arc::ptr_eq(c, &self.closed))
        {
            windows.remove(self.id);
        }
    }
}

struct Lease<'a> {
    registry: &'a Registry,
    closed: Arc<CancellationToken>,
}

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        let mut proxy = self.registry.proxy.lock().unwrap();
        *proxy = None;
        self.registry.active.send_replace(false);
    }
}

impl Registry {
    pub(crate) fn register<'a>(&'a self, client: &'a str) -> Option<Window<'a>> {
        let id = client
            .strip_prefix("tw-")
            .filter(|id| super::valid_id(id))?;
        let closed = Arc::new(CancellationToken::new());
        if let Some(old) = self
            .windows
            .lock()
            .unwrap()
            .insert(id.to_string(), closed.clone())
        {
            old.cancel();
        }
        Some(Window {
            registry: self,
            id,
            closed,
        })
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<bool> {
        self.active.subscribe()
    }

    fn claim(&self, offer: &Offer, port: u16) -> Result<Lease<'_>, Reply> {
        let closed = self
            .windows
            .lock()
            .unwrap()
            .get(&offer.window)
            .cloned()
            .filter(|t| !t.is_cancelled())
            .ok_or(Reply::WindowClosed)?;
        let mut proxy = self.proxy.lock().unwrap();
        if proxy.is_some() {
            return Err(Reply::Busy);
        }
        *proxy = Some(format!(
            "http://termexo:{}@127.0.0.1:{port}",
            offer.password
        ));
        self.active.send_replace(true);
        Ok(Lease {
            registry: self,
            closed,
        })
    }

    pub(crate) async fn serve(&self, mut link: Link<WebSocket>) {
        let Ok(offer) = link.receive_offer().await else {
            return;
        };
        let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)).await else {
            let _ = link.send(&Reply::Failed).await;
            return;
        };
        let Ok(addr) = listener.local_addr() else {
            return;
        };
        let lease = match self.claim(&offer, addr.port()) {
            Ok(lease) => lease,
            Err(reason) => {
                let _ = link.send(&reason).await;
                return;
            }
        };
        if link.send(&Reply::Started).await.is_err() {
            return;
        }
        let (wire, mux) = duplex(128 * 1024);
        tokio::select! {
            _ = lease.closed.cancelled() => {},
            _ = link.pump(wire) => {},
            _ = accept(listener, mux) => {},
        }
        // No listener or child socket can outlive the sealed connection.
    }

    /// Apply only at the point of spawning a new Agent. Never save the endpoint or
    /// credentials in a profile, launch command, terminal row or process-wide environment.
    #[cfg(any(not(feature = "desktop"), test))]
    pub(crate) fn apply(&self, agent: Option<&str>, env: &mut HashMap<String, String>) {
        if !matches!(
            agent,
            Some("claude" | "codex" | "opencode" | "pi" | "grok" | "antigravity" | "kimi" | "amp")
        ) {
            return;
        }
        let Some(url) = self.proxy.lock().unwrap().clone() else {
            return;
        };
        env.retain(|key, _| {
            !matches!(
                key.to_ascii_uppercase().as_str(),
                "HTTP_PROXY"
                    | "HTTPS_PROXY"
                    | "ALL_PROXY"
                    | "NO_PROXY"
                    | "NPM_CONFIG_PROXY"
                    | "NPM_CONFIG_HTTPS_PROXY"
                    | "NPM_CONFIG_NOPROXY"
                    | "NODE_USE_ENV_PROXY"
            )
        });
        env.insert("NODE_USE_ENV_PROXY".into(), "1".into());
        for (upper, lower) in [
            ("HTTP_PROXY", "http_proxy"),
            ("HTTPS_PROXY", "https_proxy"),
            ("ALL_PROXY", "all_proxy"),
            ("NPM_CONFIG_PROXY", "npm_config_proxy"),
            ("NPM_CONFIG_HTTPS_PROXY", "npm_config_https_proxy"),
        ] {
            insert_proxy_env(env, upper, lower, url.clone());
        }
        insert_no_proxy_env(env, BYPASS.into());
        insert_proxy_env(
            env,
            "NPM_CONFIG_NOPROXY",
            "npm_config_noproxy",
            BYPASS.into(),
        );
    }
}

async fn accept(listener: TcpListener, io: DuplexStream) {
    let mut mux = multiplexer(io, yamux::Mode::Client);
    let mut connections = JoinSet::new();
    // Always poll inbound, including while waiting on an outbound stream's ACK window.
    // Only the host opens streams; an inbound stream is a protocol violation.
    let mut pending = None;
    loop {
        tokio::select! {
            result = listener.accept(), if pending.is_none() && connections.len() < MAX_STREAMS => {
                let Ok((tcp, _)) = result else { return };
                pending = Some(tcp);
            }
            _ = connections.join_next(), if !connections.is_empty() => {}
            stream = poll_fn(|cx| {
                if mux.poll_next_inbound(cx).is_ready() {
                    return std::task::Poll::Ready(None);
                }
                if pending.is_some() {
                    return mux.poll_new_outbound(cx).map(Result::ok);
                }
                std::task::Poll::Pending
            }) => {
                let (Some(stream), Some(mut tcp)) = (stream, pending.take()) else { return };
                connections.spawn(async move {
                    // A local client that never sends a request must not occupy a slot forever.
                    let mut first = [0u8; 1];
                    if !matches!(tokio::time::timeout(super::HANDSHAKE, tcp.peek(&mut first)).await, Ok(Ok(1))) {
                        return;
                    }
                    let mut stream = stream.compat();
                    let _ = copy_bidirectional(&mut stream, &mut tcp).await;
                });
            }
        }
    }
}
