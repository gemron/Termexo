use super::*;
use crate::third_party_notifications::content::NotificationKind as Kind;
use lettre::transport::smtp::client::{Certificate, Tls, TlsParameters};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
    thread,
    time::Duration,
};

// Only the test binary trusts a short-lived test CA, pinned to the ephemeral
// listener it created. No real mailbox, OS trust store or user data is needed.
static ROOTS: LazyLock<Mutex<HashMap<u16, Vec<u8>>>> = LazyLock::new(Default::default);

pub(super) fn local_tls(profile: &Profile) -> Option<Tls> {
    if profile.host != "127.0.0.1" {
        return None;
    }
    let der = ROOTS.lock().unwrap().get(&profile.port)?.clone();
    let params = TlsParameters::builder(profile.host.clone())
        .add_root_certificate(Certificate::from_der(der).unwrap())
        .build()
        .unwrap();
    Some(match profile.security {
        Security::Tls => Tls::Wrapper(params),
        Security::Starttls => Tls::Required(params),
    })
}

struct Smtp {
    port: u16,
    stop: Arc<AtomicBool>,
    received: tokio::sync::mpsc::UnboundedReceiver<String>,
    handle: Option<thread::JoinHandle<()>>,
}

fn line(input: &mut impl BufRead) -> String {
    let mut data = String::new();
    input.read_line(&mut data).unwrap();
    data
}

impl Smtp {
    fn new(upgrade: bool) -> Self {
        use rustls::{pki_types::PrivatePkcs8KeyDer, ServerConfig, ServerConnection, StreamOwned};
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".to_owned()]).unwrap();
        ROOTS.lock().unwrap().insert(port, cert.cert.der().to_vec());
        let config = Arc::new(
            ServerConfig::builder()
                .with_no_client_auth()
                .with_single_cert(
                    vec![cert.cert.der().clone()],
                    PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der()).into(),
                )
                .unwrap(),
        );
        let (sender, received) = tokio::sync::mpsc::unbounded_channel();
        let stop = Arc::new(AtomicBool::new(false));
        let quitting = stop.clone();
        let handle = thread::spawn(move || {
            while !quitting.load(Ordering::Relaxed) {
                let (mut socket, _) = match listener.accept() {
                    Ok(v) => v,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(8));
                        continue;
                    }
                    Err(e) => panic!("{e}"),
                };
                socket.set_nonblocking(false).unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                if upgrade {
                    let mut plain = BufReader::new(socket);
                    plain.get_mut().write_all(b"220 localhost\r\n").unwrap();
                    assert!(line(&mut plain).starts_with("EHLO "));
                    plain
                        .get_mut()
                        .write_all(b"250-localhost\r\n250 STARTTLS\r\n")
                        .unwrap();
                    assert_eq!(line(&mut plain), "STARTTLS\r\n");
                    plain.get_mut().write_all(b"220 begin TLS\r\n").unwrap();
                    socket = plain.into_inner();
                }
                let mut tls = BufReader::new(StreamOwned::new(
                    ServerConnection::new(config.clone()).unwrap(),
                    socket,
                ));
                if !upgrade {
                    tls.get_mut().write_all(b"220 localhost\r\n").unwrap();
                }
                assert!(line(&mut tls).starts_with("EHLO "));
                tls.get_mut()
                    .write_all(b"250-localhost\r\n250 AUTH PLAIN\r\n")
                    .unwrap();
                let auth = line(&mut tls);
                let Some(b64) = auth.strip_prefix("AUTH PLAIN ") else {
                    panic!("expected encrypted authentication")
                };
                let raw = data_encoding::BASE64.decode(b64.trim().as_bytes()).unwrap();
                if raw != b"\0sample@example.org\0test-app-password" {
                    tls.get_mut()
                        .write_all(b"535 private-auth-response\r\n")
                        .unwrap();
                    continue;
                }
                tls.get_mut().write_all(b"235 ok\r\n").unwrap();
                assert!(line(&mut tls).starts_with("MAIL FROM:<sample@example.org>"));
                tls.get_mut().write_all(b"250 ok\r\n").unwrap();
                assert!(line(&mut tls).starts_with("RCPT TO:<sample@example.org>"));
                tls.get_mut().write_all(b"250 ok\r\n").unwrap();
                assert_eq!(line(&mut tls), "DATA\r\n");
                tls.get_mut().write_all(b"354 ready\r\n").unwrap();
                let mut message = String::new();
                loop {
                    let s = line(&mut tls);
                    assert!(!s.is_empty());
                    if s == ".\r\n" {
                        break;
                    }
                    message.push_str(&s);
                }
                tls.get_mut().write_all(b"250 accepted\r\n").unwrap();
                let _ = sender.send(message);
                // A pause or unbind may drop the transport immediately after
                // DATA was accepted. QUIT is optional during that teardown.
                let mut tail = String::new();
                if tls.read_line(&mut tail).is_ok() && tail.starts_with("QUIT") {
                    let _ = tls.get_mut().write_all(b"221 bye\r\n");
                }
            }
        });
        Self {
            port,
            stop,
            received,
            handle: Some(handle),
        }
    }
    fn profile(&self) -> Profile {
        transport::validate(serde_json::from_value(json!({"email":"sample@example.org","host":"127.0.0.1","port":self.port,"security":"tls"})).unwrap()).unwrap()
    }
    async fn next(&mut self) -> String {
        tokio::time::timeout(Duration::from_secs(7), self.received.recv())
            .await
            .expect("message missing")
            .unwrap()
    }
}

impl Drop for Smtp {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        ROOTS.lock().unwrap().remove(&self.port);
        if let Some(handle) = self.handle.take() {
            if !thread::panicking() {
                handle.join().unwrap();
            }
        }
    }
}

#[tokio::test]
async fn encrypted_smtp_sends_both_parts_and_redacts_auth_failures() {
    for upgrade in [false, true] {
        let mut server = Smtp::new(upgrade);
        let mut profile = server.profile();
        if upgrade {
            profile.security = Security::Starttls;
        }
        let error = test(&profile, "bad".into(), Preferences::default())
            .await
            .unwrap_err();
        assert_eq!(error, "auth_failed");
        test(&profile, "test-app-password".into(), Preferences::default())
            .await
            .unwrap();
        let message = server.next().await;
        assert!(message.contains("multipart/alternative"));
        assert!(message.contains("text/plain") && message.contains("text/html"));
        assert!(!message.contains("test-app-password"));
        assert!(!message.contains("#mail="));
    }
}

#[test]
fn smtp_identity_is_bound_to_host_transport_and_recipient() {
    let profile:Profile=serde_json::from_value(json!({"email":" alice@example.org ","host":" SMTP.EXAMPLE.ORG ","security":"tls","port":465})).unwrap();
    let good = transport::validate(profile).unwrap();
    assert_eq!(good.username, "alice@example.org");
    assert_eq!(good.recipient, "alice@example.org");
    assert_eq!(good.host, "smtp.example.org");
    let saved = Binding {
        profile: good.clone(),
        preferences: Default::default(),
        id: "test".into(),
    };
    let key = saved.key();
    for bad in [
        "smtp://domain",
        "host\r\nMAIL FROM:<x>",
        "host:123",
        "a..com",
        "",
    ] {
        let mut p = good.clone();
        p.host = bad.to_owned();
        assert!(transport::validate(p).is_err());
    }
    let mut b = saved;
    b.profile.recipient = "new@example.org".into();
    assert_ne!(b.key(), key);
    b.profile = good;
    b.profile.host = "other.example.org".into();
    assert_ne!(b.key(), key);
    b.profile.email = "x@z.com\r\nBcc: x@foo.com".into();
    assert!(transport::validate(b.profile).is_err());
}

#[test]
fn html_and_plain_text_are_bounded_and_show_only_intended_context() {
    let n = events::Notice {
        kind: Kind::Approval,
        workspace: "a <b> ' & \"\r\n".into(),
        name: "test\nBcc: user@invalid".repeat(20),
        agent: "codex".into(),
        terminal_id: Some("INTERNAL".into()),
    };
    let link = crate::remote::mail_links::Link {
        id: "sample".into(),
        url: "https://example.org/#mail=single.use".into(),
    };
    let body = template::render(Some(&n), Some(&link), false, true);
    assert!(!body.subject.contains(['\r', '\n']) && body.subject.chars().count() < 160);
    assert!(!body.html.contains("<b>") && body.html.contains("&lt;b&gt;"));
    for part in [body.html, body.plain] {
        assert!(part.contains("15 分钟") && part.contains(&link.url) && !part.contains("INTERNAL"));
    }
    let no_link = template::render(Some(&n), None, true, true);
    assert!(!no_link.html.contains("href="));
}

fn workspace(status: &str) -> crate::database::Workspace {
    serde_json::from_value(json!({
        "id":"w","name":"Sample","projectPath":".","projectType":"other",
        "activeBranch":"main","favorite":false,"lastOpenedAt":1,"layout":"grid",
        "terminals":[{"id":"t","name":"Build","workingDirectory":".","shell":"sh","agentType":"claude","status":status,"model":"auto","branch":"main"}]
    })).unwrap()
}

#[test]
fn new_occurrences_only_coalesce_hooks_terminal_status_and_task_updates() {
    use crate::hooks::AgentEvent;
    let event = |id: &str, ty: &str, at: i64| AgentEvent {
        agent_type: "claude".into(),
        terminal_id: "t".into(),
        native_session_id: None,
        event_key: id.into(),
        event_type: ty.into(),
        created_at: at,
        detail: Value::Null,
    };
    let mut tracker = events::Tracker::baseline(&[workspace("WAITING_INPUT")], &[], 100);
    assert!(tracker.workspace(&workspace("WAITING_INPUT")).is_empty());
    assert!(tracker
        .hooks(&[event("restored", "user.input.required", 99)])
        .is_empty());
    tracker.workspace(&workspace("RUNNING"));
    assert_eq!(tracker.workspace(&workspace("WAITING_INPUT")).len(), 1);
    assert!(tracker
        .hooks(&[event("1", "user.input.required", 101)])
        .is_empty());
    assert!(tracker
        .hooks(&[event("1", "user.input.required", 101)])
        .is_empty());
    assert_eq!(
        tracker.hooks(&[event("2", "approval.required", 102)]).len(),
        1
    );
    assert!(tracker.workspace(&workspace("WAITING_APPROVAL")).is_empty());
    assert_eq!(
        tracker.hooks(&[event("3", "approval.required", 103)]).len(),
        1
    );
    assert_eq!(tracker.hooks(&[event("4", "tool.failed", 104)]).len(), 1);
    assert!(tracker.exit("t", false).is_empty());
    assert!(tracker.workspace(&workspace("FAILED")).is_empty());
    tracker.workspace(&workspace("RUNNING"));
    assert_eq!(tracker.workspace(&workspace("FAILED")).len(), 1);
    let task = |stage: &str| json!({"workspaceId":"w","tasks":[{"id":"row","stage":stage,"title":"A","terminalId":"t"}]});
    assert!(tracker.tasks(&task("active")).is_empty());
    assert_eq!(tracker.tasks(&task("completed")).len(), 1);
    assert!(tracker
        .hooks(&[event("5", "task.completed", 105)])
        .is_empty());
    tracker.remove("w");
    assert!(tracker
        .hooks(&[event("6", "agent.timeout", 106)])
        .is_empty());
    let mut ignored = workspace("RUNNING");
    ignored.terminals[0].account_login = true;
    tracker.workspace(&ignored);
    assert!(tracker
        .hooks(&[event("7", "agent.timeout", 107)])
        .is_empty());
    assert!(!Preferences::default().accepts(Kind::Completed));
    for k in [Kind::Input, Kind::Approval, Kind::Error] {
        assert!(Preferences::default().accepts(k));
    }
}

#[cfg(not(feature = "desktop"))]
#[tokio::test]
async fn headless_mail_runs_without_a_browser_and_bad_rebind_does_not_replace_the_account() {
    use crate::{headless::runtime::Host, remote::bridge::dispatch, storage::DataDirectories};
    let mut smtp = Smtp::new(false);
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let host = Host::default();
    let app = host.handle();
    app.manage(DataDirectories {
        active: root.to_owned(),
        default: root.to_owned(),
    });
    let hub = crate::initialize_workspace(&app, root, CredentialStore::for_test(root)).unwrap();
    app.manage(RemoteAccessManager::new(app.clone(), hub.clone()));
    let api = |request: Value| {
        dispatch(
            &app,
            "email_notifications".into(),
            json!({"request":request}),
            false,
        )
    };
    let read = json!({"action":"read"});
    assert!(dispatch(
        &app,
        "email_notifications".into(),
        json!({"request":read}),
        true
    )
    .await
    .is_err());
    let first = api(read.clone()).await.unwrap();
    assert_eq!(first["profile"], Value::Null);
    assert_eq!(first["preferences"]["completed"], false);
    assert_eq!(first["preferences"]["includeLink"], true);
    app.state::<WorkspaceDatabase>()
        .save(&workspace("RUNNING"))
        .unwrap();
    let bind = |secret: &str| json!({"action":"bind","profile":smtp.profile(),"secret":secret,"preferences":{"english":true}});
    let valid = bind("test-app-password");
    let invalid = bind("wrong");
    let saved = api(valid).await.unwrap();
    assert_eq!(saved["profile"]["email"], "sample@example.org");
    assert!(!saved.to_string().contains("test-app-password"));
    assert!(saved["origin"].is_null());
    let db = app.state::<WorkspaceDatabase>();
    let stored = db.read_app_setting(KEY).unwrap().unwrap();
    assert!(!stored.contains("test-app-password"));
    smtp.next().await;
    assert_eq!(api(invalid).await.unwrap_err(), "auth_failed");
    assert_eq!(db.read_app_setting(KEY).unwrap().unwrap(), stored);

    // The host alone consumes this hook. There is no frontend polling or
    // browser connection in this test and the payload must stay out of email.
    let event = json!({"eventKey":"prompt_1","terminalId":"t","receivedAt":now(),
        "payload":{"hook_event_name":"PermissionRequest","tool_name":"AskUserQuestion","tool_input":{"text":"private content"}}});
    std::fs::write(
        root.join("claude-hook-events.jsonl"),
        format!("{event}\n{event}\n"),
    )
    .unwrap();
    let data = smtp.next().await;
    assert!(data.contains("Subject:"));
    assert!(!data.contains("private content") && !data.contains("#mail="));
    let saved = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let status = api(read.clone()).await.unwrap();
            if status["last"]["test"] == false {
                break status;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(saved["last"]["error"].is_null());
    assert!(
        tokio::time::timeout(Duration::from_millis(200), smtp.received.recv())
            .await
            .is_err()
    );
    let mut preferences = saved["preferences"].clone();
    preferences["enabled"] = false.into();
    api(json!({"action":"update","preferences":preferences}))
        .await
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(180), smtp.received.recv())
            .await
            .is_err()
    );
    let key = Binding::read(&db).unwrap().unwrap().key();
    assert!(app.state::<CredentialStore>().contains(&key).unwrap());
    let status = api(json!({"action":"unbind"})).await.unwrap();
    assert!(status["profile"].is_null());
    assert!(status["last"].is_null());
    assert!(!app.state::<CredentialStore>().contains(&key).unwrap());
}

#[cfg(not(feature = "desktop"))]
#[tokio::test]
async fn host_restart_recovers_the_binding_and_skips_historical_and_paused_events() {
    use crate::{headless::runtime::Host, storage::DataDirectories};
    let mut smtp = Smtp::new(false);
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let launch = || {
        let host = Host::default();
        let app = host.handle();
        app.manage(DataDirectories {
            active: root.to_owned(),
            default: root.to_owned(),
        });
        let hub = crate::initialize_workspace(&app, root, CredentialStore::for_test(root)).unwrap();
        app.manage(RemoteAccessManager::new(app.clone(), hub.clone()));
        refresh(&app);
        (host, app, hub)
    };
    {
        let (_host, app, hub) = launch();
        app.state::<WorkspaceDatabase>()
            .save(&workspace("WAITING_INPUT"))
            .unwrap();
        let bind = Request::Bind {
            profile: smtp.profile(),
            secret: "test-app-password".into(),
            preferences: Preferences::default(),
        };
        email_notifications(app.clone(), bind).await.unwrap();
        smtp.next().await;
        hub.email.stop();
        tokio::task::yield_now().await;
    }

    let (_host, app, hub) = launch();
    let api = |request| email_notifications(app.clone(), request);
    let db = app.state::<WorkspaceDatabase>();
    assert!(api(Request::Read).await.unwrap().profile.is_some());
    assert!(
        tokio::time::timeout(Duration::from_millis(150), smtp.received.recv())
            .await
            .is_err()
    );
    let observe = |status: &str| {
        let current = workspace(status);
        db.save(&current).unwrap();
        hub.email
            .observe(Some(&app), |tracker| tracker.workspace(&current));
    };
    observe("RUNNING");
    observe("WAITING_APPROVAL");
    smtp.next().await;
    db.write_app_setting("third-party-notifications.v1", r#"{"enabled":false}"#)
        .unwrap();
    refresh(&app);
    assert!(!api(Request::Read).await.unwrap().master_enabled);
    assert_eq!(api(Request::Test).await.err().as_deref(), Some("paused"));
    observe("RUNNING");
    observe("FAILED");
    db.write_app_setting("third-party-notifications.v1", r#"{"enabled":true}"#)
        .unwrap();
    refresh(&app);
    observe("FAILED");
    assert!(
        tokio::time::timeout(Duration::from_millis(250), smtp.received.recv())
            .await
            .is_err()
    );
    observe("RUNNING");
    observe("COMPLETED");
    assert!(
        tokio::time::timeout(Duration::from_millis(200), smtp.received.recv())
            .await
            .is_err()
    );
    let preferences = Preferences {
        completed: true,
        ..Preferences::default()
    };
    api(Request::Update { preferences }).await.unwrap();
    observe("RUNNING");
    observe("COMPLETED");
    smtp.next().await;
    api(Request::Unbind).await.unwrap();
}
