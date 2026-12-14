//! A WebView cannot use the host's private trust store. Keep TLS in the Rust
//! client and give this one window an isolated, short-lived local origin.
//! Only the bundled workbench and a fixed, certificate-pinned WSS route exist.
use std::{sync::Arc, time::Duration};

use axum::{
    extract::{
        ws::{CloseFrame, Message, WebSocket},
        State, WebSocketUpgrade,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message as Upstream;
use tokio_util::sync::{CancellationToken, DropGuard};

use super::{probe, store::NormalizedHostUrl};

type AssetHandler = dyn Fn(&HeaderMap, &str, &str) -> Response + Send + Sync;

struct Route {
    authority: String,
    base: String,
    target: NormalizedHostUrl,
    assets: Box<AssetHandler>,
    stop: CancellationToken,
}

pub(super) struct WindowBridge {
    pub url: String,
    _stop: DropGuard,
}

impl WindowBridge {
    pub async fn start(
        app: tauri::AppHandle,
        target: NormalizedHostUrl,
        headless: bool,
    ) -> Result<Self, String> {
        Self::serve(
            target,
            Box::new(move |headers, path, base| {
                crate::remote::server::desktop_asset(&app, headers, path, base, headless)
            }),
        )
        .await
    }

    pub(super) async fn serve(
        target: NormalizedHostUrl,
        assets: Box<AssetHandler>,
    ) -> Result<Self, String> {
        if !target.secure || target.fingerprint.is_none() {
            return Err("请先确认证书指纹。".into());
        }
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| e.to_string())?;
        let authority = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .to_string();
        let base = format!(
            "/_termexo/{}/",
            termexo_relay_protocol::secret::random_base64url(24)?
        );
        let url = format!("http://{authority}{base}");
        let stop = CancellationToken::new();
        let router = Router::new()
            .route(&format!("{base}ws"), get(upgrade))
            .fallback(get(asset))
            .with_state(Arc::new(Route {
                authority,
                base,
                target,
                assets,
                stop: stop.clone(),
            }));
        let guard = stop.clone().drop_guard();
        tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, router)
                .with_graceful_shutdown(stop.cancelled_owned())
                .await
            {
                tracing::warn!(%error, "远程主机窗口连接已停止");
            }
        });
        Ok(Self { url, _stop: guard })
    }
}

fn allowed(route: &Route, headers: &HeaderMap) -> bool {
    headers
        .get(header::HOST)
        .is_some_and(|host| host == route.authority.as_str())
        && !route.stop.is_cancelled()
}

async fn asset(State(route): State<Arc<Route>>, headers: HeaderMap, uri: Uri) -> Response {
    let Some(path) = uri.path().strip_prefix(&route.base) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !allowed(&route, &headers)
        || path.contains("..")
        || path.contains(['%', '\\'])
        || path.starts_with('/')
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut response = (route.assets)(&headers, path, &route.base);
    let headers = response.headers_mut();
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    response
}

async fn upgrade(
    State(route): State<Arc<Route>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let origin = format!("http://{}", route.authority);
    if !allowed(&route, &headers)
        || !headers
            .get(header::ORIGIN)
            .is_some_and(|v| v == origin.as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.on_upgrade(move |socket| async move {
        tokio::select! {
            _ = route.stop.cancelled() => {}
            _ = forward(socket, &route.target) => {}
        }
    })
}

async fn forward(mut local: WebSocket, target: &NormalizedHostUrl) {
    let mut remote =
        match tokio::time::timeout(Duration::from_secs(8), probe::connect_socket(target)).await {
            Ok(Ok(socket)) => socket,
            _ => return,
        };
    // Do not interpret session data. The WebView and the remote machine seal
    // their own frames, and perform the normal v2 challenge-response handshake.
    loop {
        tokio::select! {
            message = local.next() => match message {
                Some(Ok(Message::Text(text))) => {
                    if remote.send(Upstream::text(text.as_str())).await.is_err() {break;}
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => (),
                _ => break,
            },
            message = remote.next() => match message {
                Some(Ok(Upstream::Text(text))) => {
                    if local.send(Message::text(text.as_str())).await.is_err() {break;}
                }
                Some(Ok(Upstream::Close(frame))) => {
                    let _ = local.send(Message::Close(frame.map(|f| CloseFrame{
                        code: f.code.into(), reason: f.reason.to_string().into()
                    }))).await;
                    break;
                }
                Some(Ok(Upstream::Ping(_) | Upstream::Pong(_))) => (),
                _ => break,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_hosts::store::normalize_host_url;
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Error as SocketError};

    #[tokio::test]
    async fn each_window_has_a_private_base_and_checks_both_host_and_origin() {
        let mut target = normalize_host_url("https://127.0.0.1:1/").unwrap();
        assert!(
            WindowBridge::serve(target.clone(), Box::new(|_, _, _| ().into_response()))
                .await
                .is_err()
        );
        target.fingerprint = Some("0".repeat(64));
        let bridge = WindowBridge::serve(
            target,
            Box::new(|_, path, base| format!("{base}{path}").into_response()),
        )
        .await
        .unwrap();
        let page = url::Url::parse(&bridge.url).unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let asset = client
            .get(format!("{}entry.js", bridge.url))
            .send()
            .await
            .unwrap();
        assert_eq!(asset.status(), StatusCode::OK);
        assert_eq!(asset.headers()["referrer-policy"], "no-referrer");
        assert_eq!(asset.headers()["cache-control"], "no-store");
        assert_eq!(
            asset.text().await.unwrap(),
            format!("{}entry.js", page.path())
        );
        let origin = page.origin().ascii_serialization();
        for url in [
            format!("{origin}/"),
            format!("{}a%2fb", bridge.url),
            format!("{origin}/_termexo/unrelated/"),
        ] {
            assert_eq!(
                client.get(url).send().await.unwrap().status(),
                StatusCode::NOT_FOUND
            );
        }
        assert_eq!(
            client
                .get(&bridge.url)
                .header("host", "other.test")
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        let ws = format!("{}ws", bridge.url.replacen("http:", "ws:", 1));
        for value in [None, Some("https://other.test")] {
            let mut request = ws.as_str().into_client_request().unwrap();
            if let Some(value) = value {
                request
                    .headers_mut()
                    .insert("origin", value.parse().unwrap());
            }
            let result = tokio_tungstenite::connect_async(request).await;
            assert!(
                matches!(result,Err(SocketError::Http(response)) if response.status()==StatusCode::FORBIDDEN)
            );
        }
        drop(bridge);
        tokio::task::yield_now().await;
        assert!(!client
            .get(page)
            .send()
            .await
            .is_ok_and(|r| r.status().is_success()));
    }
}
