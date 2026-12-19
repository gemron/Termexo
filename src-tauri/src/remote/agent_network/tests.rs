//! Real TCP sockets, a pair of sealed WebSockets and a disposable upstream. No
//! Internet, installed CLI or OS proxy is required to exercise the entire data path.
use super::{proxy::Proxy, Link, Registry, Reply};
use crate::remote::session_crypto::{Direction, HandshakeNonce, SessionSecrets};
use axum::{extract::WebSocketUpgrade, routing::get, Router};
use data_encoding::BASE64;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

const ID: &str = "abcdefghijklmnopqrstuvwx";
const CLIENT: &str = "tw-abcdefghijklmnopqrstuvwx";
const PASSWORD: &str = "testonlypassword12345678";
type Client = Link<WebSocketStream<MaybeTlsStream<TcpStream>>>;

async fn link(registry: Arc<Registry>) -> Client {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/ws", listener.local_addr().unwrap());
    let secrets = Arc::new(SessionSecrets::derive(
        "test",
        &HandshakeNonce::generate().unwrap().bytes,
        &HandshakeNonce::generate().unwrap().bytes,
    ));
    let client = secrets.clone();
    let (stop, stopped) = tokio::sync::oneshot::channel();
    let router = Router::new().route(
        "/ws",
        get(move |ws: WebSocketUpgrade| async move {
            ws.on_upgrade(move |socket| async move {
                let channel = Link::new(
                    socket,
                    secrets.opener(Direction::ClientToServer),
                    secrets.sealer(Direction::ServerToClient),
                );
                registry.serve(channel).await;
            })
        }),
    );
    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
    });
    let (socket, _) = connect_async(url).await.unwrap();
    let _ = stop.send(());
    Link::new(
        socket,
        client.opener(Direction::ServerToClient),
        client.sealer(Direction::ClientToServer),
    )
}

fn address(registry: &Registry) -> String {
    let mut env = HashMap::new();
    registry.apply(Some("codex"), &mut env);
    let uri = url::Url::parse(&env["HTTPS_PROXY"]).unwrap();
    assert_eq!(uri.password(), Some(PASSWORD));
    assert_eq!(uri.host_str(), Some("127.0.0.1"));
    format!("127.0.0.1:{}", uri.port().unwrap())
}

async fn header(stream: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        bytes.push(stream.read_u8().await.unwrap());
        assert!(bytes.len() < 8192);
    }
    String::from_utf8(bytes).unwrap()
}

async fn request(addr: &str, line: &str, auth: bool) -> (TcpStream, String) {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let header_value = if auth {
        format!(
            "Proxy-Authorization: Basic {}\r\n",
            BASE64.encode(format!("termexo:{PASSWORD}").as_bytes())
        )
    } else {
        String::new()
    };
    let msg = format!("{line} HTTP/1.1\r\nHost: wrong.example\r\n{header_value}\r\n");
    stream.write_all(msg.as_bytes()).await.unwrap();
    let head = header(&mut stream).await;
    (stream, head)
}

#[tokio::test]
async fn validates_lease_scope_and_keeps_only_one_sharing_desktop() {
    let registry = Arc::new(Registry::default());
    let mut status = registry.subscribe();
    let mut source = link(registry.clone()).await;
    assert_eq!(source.offer(ID, PASSWORD).await, Ok(Reply::WindowClosed));
    let old = registry.register(CLIENT).unwrap();
    let mut source = link(registry.clone()).await;
    assert_eq!(source.offer(ID, PASSWORD).await, Ok(Reply::Started));
    assert!(*status.borrow_and_update());
    let mut second = link(registry.clone()).await;
    assert_eq!(second.offer(ID, PASSWORD).await, Ok(Reply::Busy));
    let profile = HashMap::from([("HTTPS_PROXY".to_string(), "original".to_string())]);
    for kind in [None, Some("shell"), Some("other")] {
        let mut env = profile.clone();
        registry.apply(kind, &mut env);
        assert_eq!(env, profile);
    }
    for kind in [
        "claude",
        "codex",
        "opencode",
        "pi",
        "grok",
        "antigravity",
        "kimi",
        "amp",
    ] {
        let mut env = profile.clone();
        registry.apply(Some(kind), &mut env);
        assert!(env["HTTP_PROXY"].contains(PASSWORD));
        assert_eq!(env["HTTPS_PROXY"], env["HTTP_PROXY"]);
        assert_eq!(env["NPM_CONFIG_PROXY"], env["HTTP_PROXY"]);
        assert_eq!(env["NODE_USE_ENV_PROXY"], "1");
        assert!(env["NO_PROXY"].contains("127.0.0.1"));
    }
    let replacement = registry.register(CLIENT).unwrap();
    drop(old);
    timeout(Duration::from_secs(3), status.changed())
        .await
        .unwrap()
        .unwrap();
    assert!(!*status.borrow_and_update());
    let mut env = profile.clone();
    registry.apply(Some("codex"), &mut env);
    assert_eq!(env, profile);
    let mut next = link(registry.clone()).await;
    assert_eq!(next.offer(ID, PASSWORD).await, Ok(Reply::Started));
    assert!(*status.borrow_and_update());
    drop(next);
    timeout(Duration::from_secs(3), status.changed())
        .await
        .unwrap()
        .unwrap();
    assert!(!*status.borrow_and_update());
    drop(replacement);
}

#[tokio::test]
async fn bursts_above_the_stream_limit_queue_without_ending_the_lease() {
    timeout(Duration::from_secs(20), async {
        let registry = Arc::new(Registry::default());
        let window = registry.register(CLIENT).unwrap();
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut source = link(registry.clone()).await;
        assert_eq!(source.offer(ID, PASSWORD).await, Ok(Reply::Started));
        let addr = address(&registry);
        let desktop =
            tokio::spawn(Proxy::new(Some(upstream.local_addr().unwrap()), PASSWORD).run(source));
        let count = super::MAX_STREAMS * 3;
        let serve = async {
            for _ in 0..count {
                let (mut socket, _) = upstream.accept().await.unwrap();
                let _ = header(&mut socket).await;
                socket
                    .write_all(b"HTTP/1.1 204 No Content\r\n\r\n")
                    .await
                    .unwrap();
            }
        };
        let clients = futures_util::future::join_all((0..count).map(|_| async {
            let (_, head) = request(&addr, "GET http://example.com/burst", true).await;
            assert!(head.starts_with("HTTP/1.1 204"), "{head}");
        }));
        tokio::join!(serve, clients);
        assert_eq!(address(&registry), addr);
        drop(window);
        desktop.await.unwrap();
    })
    .await
    .expect("all queued requests should finish");
}

#[tokio::test]
async fn authenticated_http_connect_streams_and_shutdown() {
    timeout(Duration::from_secs(12), async {
        let registry = Arc::new(Registry::default());
        let window = registry.register(CLIENT).unwrap();
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut source = link(registry.clone()).await;
        assert_eq!(source.offer(ID, PASSWORD).await, Ok(Reply::Started));
        let addr = address(&registry);
        let desktop =
            tokio::spawn(Proxy::new(Some(upstream.local_addr().unwrap()), PASSWORD).run(source));
        let (_, head) = request(&addr, "CONNECT api.example.com:443", false).await;
        assert!(head.starts_with("HTTP/1.1 407"), "{head}");
        let (_, head) = request(&addr, "CONNECT 127.0.0.1:443", true).await;
        assert!(head.starts_with("HTTP/1.1 403"), "{head}");

        let connect = async {
            let (mut target, _) = upstream.accept().await.unwrap();
            let msg = header(&mut target).await.to_lowercase();
            assert!(
                msg.starts_with("connect api.example.com:443 http/1.1"),
                "{msg}"
            );
            assert!(msg.contains("host: api.example.com:443"));
            assert!(!msg.contains("proxy-authorization"));
            target
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await
                .unwrap();
            target
        };
        let (mut target, (mut agent, head)) =
            tokio::join!(connect, request(&addr, "CONNECT api.example.com:443", true));
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");

        // Send ordinary HTTP concurrently with the first stream.
        let plain = async {
            let (mut socket, _) = upstream.accept().await.unwrap();
            let msg = header(&mut socket).await.to_lowercase();
            assert!(
                msg.starts_with("get http://example.com/path?q=1 http/1.1"),
                "{msg}"
            );
            assert!(msg.contains("host: example.com"));
            assert!(!msg.contains("proxy-authorization"));
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\ntest")
                .await
                .unwrap();
        };
        let (_, (mut response, head)) = tokio::join!(
            plain,
            request(&addr, "GET http://example.com/path?q=1", true)
        );
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        let mut body = [0; 4];
        response.read_exact(&mut body).await.unwrap();
        assert_eq!(&body, b"test");
        let payload = vec![42; 512 * 1024];
        let mut received = vec![0; payload.len()];
        let (sent, read) =
            tokio::join!(agent.write_all(&payload), target.read_exact(&mut received));
        sent.unwrap();
        read.unwrap();
        assert_eq!(received, payload);
        target.write_all(b"pong").await.unwrap();
        agent.read_exact(&mut body).await.unwrap();
        assert_eq!(&body, b"pong");

        drop(window);
        desktop.await.unwrap();
        assert!(TcpStream::connect(&addr).await.is_err());
        assert!(agent.read_u8().await.is_err());
        assert!(target.read_u8().await.is_err());
    })
    .await
    .expect("a blocked tunnel must not stall other connections");
}
