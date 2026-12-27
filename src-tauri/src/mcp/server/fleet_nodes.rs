//! Opt-in cross-repository test. Only the mock Agent completion and Tauri handle
//! are replaced. The connector, HTTP router, queues and databases are real.
use super::*;
use crate::{database::WorkspaceDatabase, verification::ServerJobs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

struct Node {
    jobs: ServerJobs,
    port: u16,
    token: String,
}

impl McpBackend for Node {
    fn settings(&self) -> McpSettings {
        McpSettings {
            enabled: true,
            port: self.port,
            terminal_access: true,
            auto_connect_agents: false,
            task_access: false,
            settings_access: false,
            allow_lan: false,
        }
    }

    fn authorized(&self, token: &str) -> bool {
        crate::remote::token::tokens_match(&self.token, token)
    }

    async fn call(self: Arc<Self>, name: String, args: Value) -> Result<Value, String> {
        if !name.starts_with("verification_") {
            return Err("Only verification is available on this test node".into());
        }
        tokio::task::spawn_blocking(move || self.jobs.check_for_test(&name, args))
            .await
            .unwrap()
    }
}

fn git(cwd: &Path, args: &[&str]) {
    let output = Command::new("git")
        .current_dir(cwd)
        .args([
            "-c",
            "user.name=Local test",
            "-c",
            "user.email=qa@example.invalid",
            "-c",
            "core.hooksPath=",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn prepare(home: &Path, node: &str, workspace: &str) -> PathBuf {
    let dir = home.join(node);
    let checkout = dir.join("checkout");
    std::fs::create_dir(&dir).unwrap();
    if node == "primary" {
        std::fs::create_dir(&checkout).unwrap();
        git(&checkout, &["init", "-q"]);
        let sample = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/order-audit");
        for file in ["check.mjs", "check.test.mjs"] {
            std::fs::copy(sample.join(file), checkout.join(file)).unwrap();
        }
        git(&checkout, &["add", "check.mjs", "check.test.mjs"]);
        git(&checkout, &["commit", "-qm", "fixture"]);
    } else {
        let source = home.join("primary/checkout");
        git(
            &dir,
            &[
                "clone",
                "-q",
                "--no-local",
                source.to_str().unwrap(),
                "checkout",
            ],
        );
    }
    let db = WorkspaceDatabase::open(dir.join("agentdock.db")).unwrap();
    let snapshot = json!({
        "id": workspace, "name": "audit", "projectPath": checkout,
        "projectType": "other", "activeBranch": "main", "favorite": false,
        "lastOpenedAt": 1, "layout": "grid", "terminals": [],
        "commonActions": [
            { "id":"check", "name":"Orders", "command":"node --test check.test.mjs",
              "workingDirectory":".", "environment":{} },
            { "id":"negative", "name":"Mismatch", "command":"node check.mjs duplicate",
              "workingDirectory":".", "environment":{} }
        ],
    });
    db.save(&serde_json::from_value(snapshot).unwrap()).unwrap();
    checkout
}

// Use Cargo's reported executable instead of guessing a target directory or hash.
fn fleet_tests(root: &Path) -> PathBuf {
    let build = Command::new(env!("CARGO"))
        .current_dir(root)
        .args([
            "test",
            "--locked",
            "--offline",
            "-p",
            "termexo-fleet",
            "--lib",
            "--no-run",
            "--message-format=json-render-diagnostics",
        ])
        .stderr(Stdio::inherit())
        .output()
        .unwrap();
    assert!(
        build.status.success(),
        "Build Fleet and fetch dependencies first"
    );
    String::from_utf8_lossy(&build.stdout)
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|r| {
            r["reason"] == "compiler-artifact"
                && r["target"]["name"] == "termexo_fleet_lib"
                && r["profile"]["test"] == true
                && r["executable"].is_string()
        })
        .map(|r| PathBuf::from(r["executable"].as_str().unwrap()))
        .expect("Fleet library test executable")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
#[ignore = "requires a trusted TERMEXO_FLEET_DIR checkout, Git and Node.js 22+"]
async fn accepts_orders_on_two_local_nodes() {
    let fleet =
        PathBuf::from(std::env::var_os("TERMEXO_FLEET_DIR").expect("Set TERMEXO_FLEET_DIR"))
            .canonicalize()
            .unwrap();
    assert!(fleet.join("src-tauri/src/runtime_flow_tests.rs").is_file());
    let client = fleet_tests(&fleet);
    let home = tempfile::tempdir().unwrap();
    let mut peers = Vec::new();
    let mut nodes = Vec::new();
    for (node, ws) in [("primary", "local-ws"), ("remote", "remote-ws")] {
        let path = prepare(home.path(), node, ws);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = crate::remote::token::generate_token().unwrap();
        peers.push(json!({"node":node, "ws":ws, "path":path, "port":port, "token":token}));
        let host = Arc::new(Node {
            jobs: ServerJobs::start(&home.path().join(node)).unwrap(),
            port,
            token,
        });
        let app = router(host.clone());
        let handle = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        nodes.push((handle, host));
    }

    // Pass disposable local credentials via a private pipe, never a flag, log or file.
    let mut child = Command::new(client)
        .current_dir(fleet.join("src-tauri"))
        .args([
            "--ignored",
            "--exact",
            "runtime::flow_tests::termexo_nodes::review_orders",
            "--nocapture",
        ])
        .env("TERMEXO_TEST_NODES", "stdin")
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let input = serde_json::to_writer(child.stdin.take().unwrap(), &peers);
    let deadline = Instant::now() + Duration::from_secs(150);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline || input.is_err() {
            let _ = child.kill();
            break child.wait().unwrap();
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    };
    for (handle, host) in nodes {
        handle.abort();
        host.jobs.shutdown();
    }
    input.unwrap();
    assert!(
        status.success(),
        "Fleet integration test failed or timed out"
    );
    // A renamed or missing test would otherwise exit successfully with zero cases.
    assert!(
        home.path().join("remote/checkout/new-file.txt").exists(),
        "Fleet did not run the checkout-change check"
    );
}
