use super::*;
use crate::config::CredentialStore;
use crate::database::WorkspaceDatabase;
use crate::headless::runtime::Host;
use crate::remote::bridge::dispatch;
use crate::storage::DataDirectories;
use tempfile::{tempdir, TempDir};

struct TestHost {
    jobs: ServerJobs,
    app: AppHandle,
    _host: Host,
    root: TempDir,
}
const SLOW: &str = if cfg!(windows) {
    "ping.exe -n 10 127.0.0.1 > NUL"
} else {
    "sleep 10"
};
fn workspace(root: &Path, cmd: &str) -> Value {
    json!({"id":"test","name":"Queue demo","projectPath":root,"projectType":"other","activeBranch":"main","favorite":false,
    "lastOpenedAt":1,"layout":"grid","terminals":[],"commonActions":[
        {"id":"check","name":"Verification","command":cmd,"workingDirectory":".","environment":{"TEST_KEY":"private-fixture"}},
        {"id":"slow","name":"Slow","command":SLOW,"workingDirectory":"."}
    ]})
}
impl TestHost {
    fn new(cmd: &str) -> Self {
        let root = tempdir().unwrap();
        Self::open(root, cmd)
    }
    fn open(root: TempDir, cmd: &str) -> Self {
        let host = Host::default();
        let app = host.handle();
        let dir = root.path();
        app.manage(DataDirectories {
            active: dir.into(),
            default: dir.into(),
        });
        crate::initialize_workspace(&app, dir, CredentialStore::for_test(dir)).unwrap();
        let jobs = ServerJobs::start(dir).unwrap();
        app.manage(jobs.clone());
        let this = Self {
            _host: host,
            app,
            root,
            jobs,
        };
        this.save(workspace(this.root.path(), cmd));
        this
    }
    fn save(&self, value: Value) {
        self.app
            .state::<WorkspaceDatabase>()
            .save(&serde_json::from_value(value).unwrap())
            .unwrap()
    }
    fn submit(&self, id: &str, action: &str, seconds: u64) -> Value {
        let p = self.jobs.queue.plan("test", action).unwrap();
        self.jobs
            .control(Request::Enqueue {
                id: id.to_string(),
                action_id: action.to_string(),
                workspace_id: "test".into(),
                stamp: p.stamp,
                timeout_seconds: seconds,
            })
            .unwrap()
    }
    fn wait(&self, id: &str, checkpoint: &str) -> Job {
        let start = Instant::now();
        loop {
            let j = one(&self.jobs.queue.lock().unwrap(), id)
                .unwrap()
                .unwrap()
                .0;
            if j.finished_at.is_some() || j.checkpoint == checkpoint {
                return j;
            }
            assert!(
                start.elapsed() < Duration::from_secs(18),
                "blocked job: {j:?}"
            );
            thread::sleep(Duration::from_millis(40));
        }
    }
}
impl Drop for TestHost {
    fn drop(&mut self) {
        self.jobs.shutdown();
    }
}
#[tokio::test]
async fn control_preview_dedup_disconnect_and_read_only_log_boundaries() {
    let cmd = if cfg!(windows) {
        "echo %TEST_KEY% & echo ran-once>>proof.txt & echo verified"
    } else {
        "echo \"$TEST_KEY\"; echo ran-once >>proof.txt; echo verified"
    };
    let t = TestHost::new(cmd);
    let call = |args, viewer| dispatch(&t.app, "control_server_job".into(), args, viewer);
    let prep = json!({"op":"prepare","workspaceId":"test","actionId":"check"});
    assert!(call(prep.clone(), true).await.is_err());
    let plan = call(prep, false).await.unwrap();
    assert!(!plan.to_string().contains("private-fixture"));
    assert_eq!(plan["environmentNames"], json!(["TEST_KEY"]));
    let args = json!({"op":"enqueue","workspaceId":"test","actionId":"check","stamp":plan["stamp"],"id":"once-only","timeoutSeconds":10});
    assert!(call(args.clone(), true).await.is_err());
    let mut bogus = args.clone();
    bogus["command"] = json!("echo unexpected");
    assert!(call(bogus, false).await.is_err());
    let (a, b) = tokio::join!(call(args.clone(), false), call(args.clone(), false));
    assert_eq!(a.unwrap()["id"], b.unwrap()["id"]);
    // No client connection or active poll is needed for completion.
    let j = t.wait("once-only", "");
    assert_eq!(j.status, "passed");
    assert_eq!(j.exit_code, Some(0));
    assert_eq!(call(args, false).await.unwrap()["status"], "passed");
    assert_eq!(
        std::fs::read_to_string(t.root.path().join("proof.txt"))
            .unwrap()
            .lines()
            .count(),
        1
    );
    let snapshot = dispatch(
        &t.app,
        "list_server_jobs".into(),
        json!({"op":"cancel","id":"once-only"}),
        true,
    )
    .await
    .unwrap();
    assert_eq!(snapshot["jobs"].as_array().unwrap().len(), 1);
    for s in [
        "verified",
        "TEST_KEY",
        "private-fixture",
        "stamp",
        "proof.txt",
    ] {
        assert!(!snapshot.to_string().contains(s));
    }
    let log = json!({"op":"log","id":"once-only"});
    assert!(call(log.clone(), true).await.is_err());
    let log = call(log, false).await.unwrap();
    assert!(log.as_str().unwrap().contains("verified"));
    assert!(!log.as_str().unwrap().contains("private-fixture"));
}

#[test]
fn preflight_rejects_stale_plan_bad_timeout_and_directories() {
    let t = TestHost::new("echo first");
    let p = t.jobs.queue.plan("test", "check").unwrap();
    let enqueue = |seconds| {
        t.jobs.control(Request::Enqueue {
            id: "preflight-1".into(),
            workspace_id: "test".into(),
            action_id: "check".into(),
            stamp: p.stamp.clone(),
            timeout_seconds: seconds,
        })
    };
    assert!(enqueue(0).is_err());
    assert!(enqueue(7201).is_err());
    let mut w = workspace(t.root.path(), "echo first");
    w["commonActions"][0]["environment"]["TEST_KEY"] = json!("different");
    t.save(w.clone());
    assert!(enqueue(20).is_err());
    w["commonActions"][0]["workingDirectory"] = json!("..");
    t.save(w);
    assert!(t.jobs.queue.plan("test", "check").is_err());
    assert!(t.jobs.queue.plan("test", "missing").is_err());
    assert!(t.jobs.list().unwrap()["jobs"]
        .as_array()
        .unwrap()
        .is_empty());
}
#[test]
fn serial_worker_rechecks_actions_and_honors_cancel() {
    let t = TestHost::new("echo before");
    t.submit("long-job-1", "slow", 15);
    assert_eq!(t.wait("long-job-1", "executing").status, "running");
    t.submit("short-job-1", "check", 10);
    t.submit("short-job-2", "check", 10);
    t.save(workspace(
        t.root.path(),
        "echo after > should-not-exist.txt",
    ));
    for id in ["short-job-2", "long-job-1"] {
        t.jobs.control(Request::Cancel { id: id.into() }).unwrap();
    }
    assert_eq!(t.wait("short-job-2", "").status, "cancelled");
    assert_eq!(t.wait("long-job-1", "").status, "cancelled");
    let j = t.wait("short-job-1", "");
    assert_eq!(j.status, "changed");
    assert_eq!(j.started_at, None);
    assert!(!t.root.path().join("should-not-exist.txt").exists());
}

#[test]
fn timeout_failure_and_acknowledgement_are_persisted() {
    let t = TestHost::new(if cfg!(windows) {
        "echo failed & exit /b 7"
    } else {
        "echo failed; exit 7"
    });
    t.submit("timeout-1", "slow", 1);
    t.submit("failure-1", "check", 15);
    let j = t.wait("timeout-1", "");
    assert_eq!(j.status, "timeout");
    assert!(j.needs_attention());
    let j = t.wait("failure-1", "");
    assert_eq!(j.exit_code, Some(7));
    assert_eq!(j.status, "failed");
    assert!(t
        .jobs
        .control(Request::Log { id: j.id.clone() })
        .unwrap()
        .as_str()
        .unwrap()
        .contains("failed"));
    t.jobs
        .control(Request::Acknowledge { id: j.id.clone() })
        .unwrap();
    assert!(!t.wait(&j.id, "").needs_attention());
    // The standalone queue still keeps the unacknowledged timeout on its action list.
    let db = t.jobs.queue.lock().unwrap();
    let open = list(&db, "SELECT body FROM server_jobs WHERE open=1").unwrap();
    assert_eq!(open.len(), 1);
    assert_eq!(open[0].id, "timeout-1");
}
#[test]
fn shutdown_and_restart_do_not_replay_unknown_steps() {
    let t = TestHost::new("echo must-not-run > unexpected.txt");
    t.submit("running-job", "slow", 30);
    assert_eq!(t.wait("running-job", "executing").status, "running");
    t.submit("pending-job", "check", 30);
    t.jobs.shutdown();
    assert_eq!(t.wait("running-job", "").status, "interrupted");
    // Reproduce the last durable checkpoint before an unclean termination.
    {
        let db = t.jobs.queue.lock().unwrap();
        let mut j = one(&db, "running-job").unwrap().unwrap().0;
        j.finished_at = None;
        j.status = "running".into();
        update(&db, &j, None).unwrap();
    }
    let restarted = ServerJobs::start(t.root.path()).unwrap();
    let list = restarted.list().unwrap();
    assert_eq!(list["jobs"][0]["checkpoint"], "waiting");
    assert_eq!(list["jobs"][1]["checkpoint"], "executing");
    for j in list["jobs"].as_array().unwrap() {
        assert_eq!(j["status"], "interrupted");
        assert_eq!(j["reason"], "restart");
    }
    assert!(!t.root.path().join("unexpected.txt").exists());
    restarted.shutdown();
}
#[test]
fn output_is_bounded_even_when_both_streams_are_noisy() {
    let bytes = Arc::new(Mutex::new(VecDeque::new()));
    let a = drain(
        Some(std::io::Cursor::new(vec![b'a'; 1000000])),
        bytes.clone(),
    );
    let b = drain(
        Some(std::io::Cursor::new(vec![b'b'; 1000000])),
        bytes.clone(),
    );
    a.join().unwrap();
    b.join().unwrap();
    assert_eq!(bytes.lock().unwrap().len(), LOG_LIMIT);
}
