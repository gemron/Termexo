//! A bounded read of a resource from a host-approved HTTP development server.
//! Requests are built from a numeric loopback address, not a client-supplied URL.
//! The service uses the authenticated command bridge, including across relays.
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use reqwest::{header, redirect::Policy, Client};
use serde::Serialize;
use std::time::Duration;
use tokio::sync::Semaphore;
use url::Url;

const MAX_BYTES: usize = 1_500_000;
static IN_FLIGHT: Semaphore = Semaphore::const_new(6);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewResource {
    mime: String,
    base64: String,
}

fn local_url(port: u16, path: &str) -> Result<Url, String> {
    if port < super::settings::MIN_PORT
        || !path.starts_with('/')
        || path.starts_with("//")
        || path.len() > 4096
        || path.contains(['\\', '#'])
        || path.chars().any(char::is_control)
    {
        return Err("preview.invalid".into());
    }
    let url =
        Url::parse(&format!("http://127.0.0.1:{port}{path}")).map_err(|_| "preview.invalid")?;
    if url.host_str() != Some("127.0.0.1") || url.port() != Some(port) {
        return Err("preview.invalid".into());
    }
    Ok(url)
}

pub async fn read(port: u16, path: &str) -> Result<PreviewResource, String> {
    let url = local_url(port, path)?;
    let _permit = IN_FLIGHT.try_acquire().map_err(|_| "preview.busy")?;
    // No ambient cookies, authorization, system proxy, or redirect to another service.
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(6))
        .build()
        .map_err(|_| "preview.offline")?;
    let mut response = client
        .get(url)
        .header(header::ACCEPT_ENCODING, "identity")
        .send()
        .await
        .map_err(|_| "preview.offline")?;
    if response.status().is_redirection() {
        return Err("preview.redirect".into());
    }
    if !response.status().is_success() {
        return Err(format!("preview.http.{}", response.status().as_u16()));
    }
    let mime = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if !matches!(
        mime.as_str(),
        "text/html"
            | "text/plain"
            | "text/css"
            | "application/json"
            | "image/jpeg"
            | "image/png"
            | "image/gif"
            | "image/webp"
            | "image/avif"
            | "image/svg+xml"
            | "image/x-icon"
            | "font/woff"
            | "font/woff2"
    ) {
        return Err("preview.unsupported".into());
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_BYTES as u64)
    {
        return Err("preview.large".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "preview.offline")? {
        if chunk.len() > MAX_BYTES - body.len() {
            return Err("preview.large".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(PreviewResource {
        mime,
        base64: STANDARD.encode(body),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[cfg(not(feature = "desktop"))]
    #[tokio::test]
    async fn bridge_requires_control_and_a_live_grant_until_the_last_byte() {
        use crate::config::CredentialStore;
        use crate::headless::runtime::Host;
        use crate::remote::{bridge, RemoteAccessManager};
        use crate::storage::DataDirectories;
        use serde_json::json;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let host = Host::default();
        let app = host.handle();
        app.manage(DataDirectories {
            active: root.to_owned(),
            default: root.to_owned(),
        });
        let hub = crate::initialize_workspace(&app, root, CredentialStore::for_test(root)).unwrap();
        let remote = RemoteAccessManager::new(app.clone(), hub);
        app.manage(remote.clone());
        let dev = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = dev.local_addr().unwrap().port();
        let request = |read_only| {
            bridge::dispatch(
                &app,
                "read_development_preview".into(),
                json!({"port":port,"path":"/hello"}),
                read_only,
            )
        };
        remote.state.lock().await.settings.enabled = true;
        assert_eq!(request(false).await.unwrap_err(), "preview.denied");
        remote.state.lock().await.settings.preview_ports = vec![port];
        assert!(request(true).await.is_err());
        assert!(bridge::dispatch(
            &app,
            "update_remote_access_settings".into(),
            json!({"settings":{"previewPorts":[port]}}),
            false
        )
        .await
        .is_err());
        for revoked in [true, false] {
            remote.state.lock().await.settings.preview_ports = vec![port];
            let serve = async {
                let (mut stream, _) = dev.accept().await.unwrap();
                let mut request = [0_u8; 1024];
                assert!(stream.read(&mut request).await.unwrap() > 0);
                if revoked {
                    remote.state.lock().await.settings.preview_ports.clear();
                }
                stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\nok").await.unwrap();
            };
            let (response, ()) = tokio::time::timeout(Duration::from_secs(8), async {
                tokio::join!(request(false), serve)
            })
            .await
            .unwrap();
            if revoked {
                assert_eq!(response.unwrap_err(), "preview.denied");
            } else {
                assert_eq!(
                    response.unwrap(),
                    json!({"mime":"text/plain","base64":"b2s="})
                );
            }
        }
        remote.state.lock().await.settings.enabled = false;
        assert_eq!(request(false).await.unwrap_err(), "preview.denied");
    }

    #[test]
    fn only_an_origin_relative_path_can_be_requested() {
        for path in [
            "",
            "https://example.invalid/",
            "//example.invalid",
            "/\\host",
            "/#x",
            "/a\r\nb",
        ] {
            assert!(local_url(3000, path).is_err(), "{path:?}");
        }
        assert!(local_url(80, "/").is_err());
        assert_eq!(
            local_url(5173, "/img/logo.png?v=2").unwrap().as_str(),
            "http://127.0.0.1:5173/img/logo.png?v=2"
        );
    }

    async fn serve(reply: &'static str) -> Result<PreviewResource, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 2048];
            let n = stream.read(&mut buffer).unwrap();
            let request = String::from_utf8_lossy(&buffer[..n]).to_ascii_lowercase();
            assert!(request.starts_with("get /demo?x=1 http/1.1"));
            assert!(!request.contains("authorization:") && !request.contains("cookie:"));
            let _ = stream.write_all(reply.as_bytes());
        });
        let result = read(port, "/demo?x=1").await;
        thread.join().unwrap();
        result
    }

    #[tokio::test]
    async fn accepts_bounded_content_and_rejects_redirects_and_oversize() {
        let result = serve("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 2\r\n\r\nok").await.unwrap();
        assert_eq!(result.mime, "text/html");
        assert_eq!(result.base64, "b2s=");
        let redirect = serve(
            "HTTP/1.1 302 Found\r\nLocation: http://example.invalid/\r\nContent-Length: 0\r\n\r\n",
        )
        .await;
        assert_eq!(redirect.unwrap_err(), "preview.redirect");
        let huge =
            serve("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2000000\r\n\r\n")
                .await;
        assert_eq!(huge.unwrap_err(), "preview.large");
        let executable = serve("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 0\r\n\r\n").await;
        assert_eq!(executable.unwrap_err(), "preview.unsupported");
    }
}
