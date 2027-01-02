//! Standalone host. The service manager owns daemonization, restart and logging.
mod cli;
use crate::verification as jobs;
pub mod credentials;
pub mod runtime;

use crate::config::{CredentialStore, REMOTE_ACCESS_CREDENTIAL_TARGET};
use crate::pty::PtyManager;
use crate::remote::{token, RemoteAccessManager};
use crate::storage::DataDirectories;
use cli::{Action, Options};
use std::fs;
use std::path::Path;
use std::time::Duration;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn run() {
    if let Err(error) = execute() {
        eprintln!("termexo-server: {error}");
        std::process::exit(1);
    }
}

fn execute() -> Result<()> {
    if std::env::args()
        .skip(1)
        .any(|arg| matches!(arg.as_str(), "-h" | "--help" | "help"))
    {
        println!("{}", cli::HELP);
        return Ok(());
    }
    let options = Options::parse(std::env::args().skip(1))?;
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "termexo_lib=info".into()),
        )
        .with_ansi(false)
        .init();

    if let Action::Token { read_only } = options.action {
        let store = CredentialStore::open(&options.root, &options.key_file, false)?;
        let token = store.get(REMOTE_ACCESS_CREDENTIAL_TARGET)?;
        println!(
            "{}",
            if read_only {
                token::RemoteAuth::new(token).read_only_token()
            } else {
                token
            }
        );
        return Ok(());
    }
    let _lock = lock_directory(&options.root)?;
    let store = CredentialStore::open(&options.root, &options.key_file, true)?;
    let existing = store.get_optional(REMOTE_ACCESS_CREDENTIAL_TARGET)?;
    if existing.is_none() || matches!(options.action, Action::Rotate) {
        store.set(REMOTE_ACCESS_CREDENTIAL_TARGET, &token::generate_token()?)?;
    }
    if matches!(options.action, Action::Rotate) {
        eprintln!("New access credentials saved. Use the token command to display them.");
        return Ok(());
    }

    if matches!(options.action, Action::Serve { .. }) {
        crate::platform::inherit_login_environment();
        crate::agent_transfer::prepare_path(&options.root)?;
    }
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let runtime = tokio::runtime::Runtime::new()?;
    let host = runtime::Host::default();
    let outcome = runtime.block_on(run_host(&host, options, store));
    runtime.shutdown_timeout(Duration::from_secs(5));
    outcome
}

fn lock_directory(root: &Path) -> Result<fs::File> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = fs::symlink_metadata(root)?;
        if !meta.is_dir() || meta.mode() & 0o077 != 0 || meta.uid() != unsafe { libc::geteuid() } {
            return Err(
                "use a private data directory owned by the service user (chmod 700)".into(),
            );
        }
    }
    let mut lock = fs::OpenOptions::new();
    lock.create(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        lock.share_mode(0);
    }
    let file = lock.open(root.join("server.lock")).map_err(|e| {
        format!(
            "cannot lock {} (is the server running?): {e}",
            root.display()
        )
    })?;
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        // SAFETY: the handle stays open until the service and all its workers have stopped.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(format!(
                "cannot lock {} (is the server running?): {}",
                root.display(),
                std::io::Error::last_os_error()
            )
            .into());
        }
    }
    Ok(file)
}

async fn run_host(host: &runtime::Host, options: Options, store: CredentialStore) -> Result<()> {
    let app = host.handle();
    app.manage(DataDirectories {
        active: options.root.clone(),
        default: options.root.clone(),
    });
    let events = crate::initialize_workspace(&app, &options.root, store)?;
    let remote = RemoteAccessManager::new(app.clone(), events);
    app.manage(remote.clone());
    match options.action {
        Action::Enroll {
            url,
            name,
            fingerprint,
            username,
        } => {
            let request = cli::enrollment(url, name, fingerprint, username)?;
            remote.enroll_relay_device(request).await?;
            eprintln!("Relay registered. Start the server to connect.");
        }
        Action::Disconnect => {
            remote.disconnect_relay().await?;
            eprintln!("Local relay registration removed.");
        }
        Action::Serve {
            bind,
            port,
            relay_only,
            preview_ports,
        } => {
            let jobs = jobs::ServerJobs::start(&options.root)?;
            app.manage(jobs.clone());
            let outcome = async {
                remote.start_service(bind, port, relay_only, preview_ports).await?;
                crate::email::refresh(&app);
                if !relay_only {
                    tracing::info!("HTTPS https://{bind}:{port}/");
                }
                tracing::info!(directory = %options.root.display(), "Termexo server ready. Use the token command locally to display access credentials.");
                tokio::select! {
                    result = shutdown_signal() => result?,
                    result = monitor(&remote) => result?,
                }
                Ok(())
            }.await;
            remote.stop_service().await;
            jobs.shutdown();
            app.state::<PtyManager>().stop_process_trees();
            tracing::info!("Termexo server stopped");
            return outcome;
        }
        Action::Token { .. } | Action::Rotate => unreachable!(),
    }
    Ok(())
}

async fn monitor(remote: &RemoteAccessManager) -> Result<()> {
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        remote.check_service().await?;
    }
}

async fn shutdown_signal() -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = signal(SignalKind::terminate())?;
        tokio::select! {
            _ = term.recv() => Ok(()),
            result = tokio::signal::ctrl_c() => result,
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::bridge::dispatch;
    use serde_json::json;

    #[test]
    fn only_one_service_can_own_a_directory() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("private");
        let guard = lock_directory(&root).unwrap();
        assert!(lock_directory(&root).is_err());
        drop(guard);
        lock_directory(&root).unwrap();
    }

    #[tokio::test]
    async fn standalone_dispatch_preserves_roles_arguments_events_and_saved_workspaces() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let workspace = json!({
            "id": "test", "name": "Headless", "projectPath": root, "projectType": "other",
            "activeBranch": "main", "favorite": false, "lastOpenedAt": 1,
            "layout": "grid", "terminals": [{
                "id": "agent", "name": "Codex", "workingDirectory": root, "shell": "sh",
                "agentType": "codex", "model": "default", "branch": "main",
                "status": "IDLE", "runtimeRevision": 3
            }]
        });
        let start = || {
            let host = runtime::Host::default();
            let app = host.handle();
            app.manage(DataDirectories {
                active: root.to_owned(),
                default: root.to_owned(),
            });
            let events =
                crate::initialize_workspace(&app, root, CredentialStore::for_test(root)).unwrap();
            (host, app, events.subscribe())
        };
        {
            let (_host, app, mut events) = start();
            let args = json!({"workspace": workspace, "originId": "browser"});
            for (command, params, read_only) in [
                ("save_workspace", args.clone(), true),
                ("save_workspace", json!({}), false),
                ("delete_workspace", json!({"workspaceId": 17}), false),
                ("plugin:list_workspaces", json!({}), false),
                ("regenerate_remote_access_token", json!({}), false),
            ] {
                assert!(dispatch(&app, command.into(), params, read_only)
                    .await
                    .is_err());
            }
            assert!(events.try_recv().is_err());
            dispatch(&app, "save_workspace".into(), args, false)
                .await
                .unwrap();
            let frame: serde_json::Value =
                serde_json::from_str(&events.try_recv().unwrap().encoded).unwrap();
            assert_eq!(frame["name"], "workspace-changed");
            assert_eq!(frame["payload"]["originId"], "browser");
            assert_eq!(
                frame["payload"]["workspace"]["terminals"][0]["runtimeRevision"],
                3
            );

            // A stale viewer saves a tab rename. Other clients and the next host load must
            // both see that edit with the current process's status.
            let mut late = workspace.clone();
            late["terminals"][0]["name"] = json!("Renamed");
            late["terminals"][0]["status"] = json!("FAILED");
            late["terminals"][0]["runtimeRevision"] = json!(2);
            dispatch(
                &app,
                "save_workspace".into(),
                json!({"workspace": late}),
                false,
            )
            .await
            .unwrap();
            let frame: serde_json::Value =
                serde_json::from_str(&events.try_recv().unwrap().encoded).unwrap();
            let terminal = &frame["payload"]["workspace"]["terminals"][0];
            assert_eq!(terminal["name"], "Renamed");
            assert_eq!(terminal["status"], "IDLE");
            assert_eq!(terminal["runtimeRevision"], 3);
        }
        let (_host, app, mut events) = start();
        let workspaces = dispatch(&app, "list_workspaces".into(), json!({}), true)
            .await
            .unwrap();
        assert_eq!(workspaces[0]["name"], "Headless");
        assert_eq!(workspaces[0]["terminals"][0]["status"], "IDLE");
        assert_eq!(workspaces[0]["terminals"][0]["runtimeRevision"], 3);
        // Both the legacy replay and the new remote reads remain available to viewers.
        for args in [
            json!({"terminalId": "missing"}),
            json!({"terminalId": "missing", "request": {"kind": "screen"}}),
            json!({"terminalId": "missing", "request": {"kind": "resume", "stream": "old", "sequence": 7}}),
            json!({"terminalId": "missing", "request": {"kind": "history"}}),
        ] {
            let snapshot = dispatch(&app, "read_terminal_scrollback".into(), args, true)
                .await
                .unwrap();
            assert_eq!(
                snapshot,
                json!({"data":"","sequence":0,"runtimeRevision":0})
            );
        }
        // Like Tauri, the standalone bridge accepts omitted optional arguments.
        dispatch(
            &app,
            "delete_workspace".into(),
            json!({"workspaceId":"test"}),
            false,
        )
        .await
        .unwrap();
        let frame: serde_json::Value =
            serde_json::from_str(&events.try_recv().unwrap().encoded).unwrap();
        assert_eq!(frame["name"], "workspace-deleted");
        assert!(frame["payload"]["originId"].is_null());
        assert_eq!(
            dispatch(&app, "list_workspaces".into(), json!({}), true)
                .await
                .unwrap(),
            json!([])
        );
    }

    #[test]
    fn only_embedded_files_are_available_to_the_browser() {
        let host = runtime::Host::default();
        let app = host.handle();
        let index = runtime::asset(&app, "index.html").unwrap();
        assert!(index.mime_type.starts_with("text/html"));
        assert!(!index.bytes.is_empty());
        for path in ["../index.html", "master.key", "/etc/passwd", "agentdock.db"] {
            assert!(runtime::asset(&app, path).is_none());
        }
    }
}
