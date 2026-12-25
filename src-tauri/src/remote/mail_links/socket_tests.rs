//! A real TLS listener and the application WebSocket router. No browser, real
//! SMTP account, public network or system-wide certificate changes are needed.
use super::*;
use crate::{
    config::CredentialStore,
    headless::runtime::Host,
    remote::{
        server::WEBSOCKET_PATH,
        session_crypto::{decode_nonce, Direction, HandshakeNonce, SealedFrame, SessionSecrets},
    },
    storage::DataDirectories,
};
use data_encoding::BASE64URL_NOPAD;
use futures_util::{SinkExt, StreamExt};
use rustls::pki_types::{pem::PemObject, CertificateDer};
use tokio_tungstenite::{connect_async_tls_with_config, tungstenite::Message, Connector};

#[tokio::test]
async fn headless_reply_socket_cannot_invoke_workbench_commands_and_loses_access_on_revocation() {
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
    // A loopback listener cannot be advertised in real mail. Issue a test
    // capability directly for this synthetic PTY and trust only its host.
    assert!(remote.mail_origin().await.is_none());
    let (terminal, _owner, input) = crate::pty::mail::fixture();
    let target = Target {
        terminal,
        workspace: "Demo".into(),
        name: "An agent".into(),
        agent: "claude".into(),
    };
    let link = remote
        .auth
        .mail
        .issue(&format!("https://{local}:{port}/"), target)
        .unwrap();
    let (_, secret) = link.url.rsplit_once('.').unwrap();
    let mut roots = rustls::RootCertStore::empty();
    roots
        .add(CertificateDer::from_pem_file(root.join("remote/cert.pem")).unwrap())
        .unwrap();
    let client = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let url = format!("wss://{local}:{port}{WEBSOCKET_PATH}");
    tokio::time::timeout(Duration::from_secs(10), async {
        let (mut socket, _) = connect_async_tls_with_config(
            url,
            None,
            false,
            Some(Connector::Rustls(Arc::new(client))),
        )
        .await
        .unwrap();
        let offer: Value =
            serde_json::from_slice(&socket.next().await.unwrap().unwrap().into_data()).unwrap();
        let server = decode_nonce(offer["nonceS"].as_str().unwrap()).unwrap();
        let nonce = HandshakeNonce::generate().unwrap();
        let keys = SessionSecrets::derive(secret, &server, &nonce.bytes);
        let auth = json!({"type":"auth","protocol":2,"mailId":link.id,"nonceC":nonce.encoded,
            "proof":BASE64URL_NOPAD.encode(&keys.proof(&server,&nonce.bytes))});
        socket.send(Message::text(auth.to_string())).await.unwrap();
        let mut sealer = keys.sealer(Direction::ClientToServer);
        let mut opener = keys.opener(Direction::ServerToClient);
        let mut decode = |message: Message| -> Value {
            let envelope: Value = serde_json::from_slice(&message.into_data()).unwrap();
            assert_eq!(envelope["type"], "sealed");
            let frame: SealedFrame = serde_json::from_value(envelope).unwrap();
            serde_json::from_slice(&opener.open(&frame).unwrap()).unwrap()
        };
        let ready = decode(socket.next().await.unwrap().unwrap());
        assert_eq!(ready["type"], "ready");
        assert_eq!(ready["mail"]["terminal"], "An agent");
        let rotated = ready["mail"]["resume"].as_str().unwrap();
        assert!(!rotated.is_empty() && rotated != secret);
        for (id, (command, args)) in [
            ("list_workspaces", json!({})),
            ("email_notifications", json!({"request":{"action":"read"}})),
            (
                "write_terminal",
                json!({"terminalId":"other","data":"ignored"}),
            ),
            ("mail_screen", json!({})),
            ("mail_reply", json!({"action":"text","text":"继续"})),
        ]
        .into_iter()
        .enumerate()
        {
            let request = json!({"type":"invoke","id":id,"command":command,"args":args});
            let frame = sealer.seal(request.to_string().as_bytes()).unwrap();
            let envelope = json!({"type":"sealed","n":frame.n,"c":frame.c});
            socket
                .send(Message::text(envelope.to_string()))
                .await
                .unwrap();
            let reply = decode(socket.next().await.unwrap().unwrap());
            assert_eq!(reply["id"], id);
            match command {
                "mail_screen" => assert!(reply["value"]["text"]
                    .as_str()
                    .unwrap()
                    .contains("needs your input")),
                "mail_reply" => assert_eq!(reply["ok"], true),
                _ => {
                    assert_eq!(reply["error"], "link_forbidden");
                    assert!(reply["value"].is_null());
                }
            }
        }
        assert_eq!(&*input.lock().unwrap(), "继续\r".as_bytes());
        remote.revoke_mail_links();
        assert!(matches!(
            socket.next().await,
            None | Some(Ok(Message::Close(_)))
        ));
    })
    .await
    .expect("test listener did not complete a sealed exchange");
    remote.stop_service().await;
}
