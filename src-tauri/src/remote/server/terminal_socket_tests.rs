//! Exercise the sealed workbench transport with a read-only viewer and synthetic PTY output.
use super::WEBSOCKET_PATH;
use crate::{
    config::CredentialStore,
    headless::runtime::Host,
    remote::{
        session_crypto::{decode_nonce, Direction, HandshakeNonce, SealedFrame, SessionSecrets},
        RemoteAccessManager, EVENT_TERMINAL_EXIT, EVENT_TERMINAL_OUTPUT,
    },
    storage::DataDirectories,
};
use data_encoding::BASE64URL_NOPAD;
use futures_util::{SinkExt, StreamExt};
use rustls::pki_types::{pem::PemObject, CertificateDer};
use serde_json::{json, Value};
use std::{net::Ipv4Addr, sync::Arc, time::Duration};
use tokio_tungstenite::{connect_async_tls_with_config, tungstenite::Message, Connector};

#[tokio::test]
async fn sealed_viewer_receives_the_selected_output_and_all_exits() {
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
    let remote = RemoteAccessManager::new(app.clone(), hub.clone());
    app.manage(remote.clone());
    let local = Ipv4Addr::LOCALHOST;
    let port = std::net::TcpListener::bind((local, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    remote
        .start_service(local, port, false, vec![])
        .await
        .unwrap();
    let mut roots = rustls::RootCertStore::empty();
    roots
        .add(CertificateDer::from_pem_file(root.join("remote/cert.pem")).unwrap())
        .unwrap();
    let client = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    tokio::time::timeout(Duration::from_secs(10), async {
        let (mut socket, _) = connect_async_tls_with_config(
            format!("wss://{local}:{port}{WEBSOCKET_PATH}"),
            None,
            false,
            Some(Connector::Rustls(Arc::new(client))),
        ).await.unwrap();
        let offer: Value =
            serde_json::from_slice(&socket.next().await.unwrap().unwrap().into_data()).unwrap();
        let server = decode_nonce(offer["nonceS"].as_str().unwrap()).unwrap();
        let nonce = HandshakeNonce::generate().unwrap();
        let keys = SessionSecrets::derive(&remote.auth.read_only_token(), &server, &nonce.bytes);
        let auth = json!({"type":"auth","protocol":2,"terminalSubscriptions":true,
            "nonceC":nonce.encoded,"proof":BASE64URL_NOPAD.encode(&keys.proof(&server,&nonce.bytes))});
        socket.send(Message::text(auth.to_string())).await.unwrap();
        let mut sealer = keys.sealer(Direction::ClientToServer);
        let mut opener = keys.opener(Direction::ServerToClient);
        let mut encode = |value: Value| {
            let frame = sealer.seal(value.to_string().as_bytes()).unwrap();
            Message::text(json!({"type":"sealed","n":frame.n,"c":frame.c}).to_string())
        };
        let mut decode = |message: Message| -> Value {
            let envelope: Value = serde_json::from_slice(&message.into_data()).unwrap();
            assert_eq!(envelope["type"], "sealed");
            let frame: SealedFrame = serde_json::from_value(envelope).unwrap();
            serde_json::from_slice(&opener.open(&frame).unwrap()).unwrap()
        };
        let ready = decode(socket.next().await.unwrap().unwrap());
        assert_eq!(ready["readOnly"], true);
        assert_eq!(ready["terminalSubscriptions"], true);
        for (step, visible) in [None, Some("a"), Some("b"), None].into_iter().enumerate() {
            if step > 0 {
                let ids: Vec<_> = visible.into_iter().collect();
                socket.send(encode(json!({"type":"terminal-subscriptions","terminalIds":ids}))).await.unwrap();
            }
            // The following read is a barrier for the subscription change.
            socket.send(encode(json!({"type":"invoke","id":1,"command":"read_terminal_scrollback",
                "args":{"terminalId":"test","request":{"kind":"screen"}}}))).await.unwrap();
            let reply = decode(socket.next().await.unwrap().unwrap());
            assert_eq!(reply["ok"], true);
            let noisy = json!({"terminalId":"hidden", "data":"x".repeat(8192)});
            // Exceed EVENT_CHANNEL_CAPACITY (2048) to verify unsubscribed host terminals never
            // lag a remote viewer into a Resync loop.
            for _ in 0..2500 { hub.publish_output("hidden", &noisy); }
            for id in ["a", "b"] {
                hub.publish_output(id, &json!({"terminalId":id, "data":"shown"}));
            }
            hub.publish(EVENT_TERMINAL_EXIT, &json!({"terminalId":"hidden"}));
            if let Some(id) = visible {
                let output = decode(socket.next().await.unwrap().unwrap());
                assert_eq!(output["name"], EVENT_TERMINAL_OUTPUT);
                assert_eq!(output["payload"]["terminalId"], id);
            }
            let exit = decode(socket.next().await.unwrap().unwrap());
            assert_eq!(exit["name"], EVENT_TERMINAL_EXIT);
        }
        socket.close(None).await.unwrap();
    }).await.expect("sealed subscription and screen request timed out");
    remote.stop_service().await;
}
