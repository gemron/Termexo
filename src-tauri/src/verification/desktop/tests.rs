use super::*;
use crate::database::WorkspaceDatabase;
use tempfile::TempDir;

fn git(dir: &Path, args: &[&str]) {
    let out = hidden_command("git")
        .current_dir(dir)
        .args([
            "-c",
            "user.name=Verification fixture",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}
struct Node {
    service: ServerJobs,
    path: PathBuf,
    _data: TempDir,
}
impl Node {
    fn create(source: Option<&Node>) -> Self {
        let data = tempfile::tempdir().unwrap();
        let root = data.path();
        let path = root.join("project");
        if let Some(original) = source {
            git(
                root,
                &[
                    "clone",
                    "-q",
                    "--no-local",
                    original.path.to_str().unwrap(),
                    "project",
                ],
            );
        } else {
            std::fs::create_dir(&path).unwrap();
            git(&path, &["init", "-q"]);
            std::fs::write(path.join("result.txt"), "verified-37\n").unwrap();
            git(&path, &["add", "result.txt"]);
            git(&path, &["commit", "-qm", "fixture"]);
        }
        let db = WorkspaceDatabase::open(root.join("agentdock.db")).unwrap();
        db.save(&serde_json::from_value(json!({
            "id":"w","name":"Project","projectPath":path,"projectType":"other","activeBranch":"main",
            "favorite":false,"lastOpenedAt":1,"layout":"grid","terminals":[],
            "commonActions":[{"id":"read","name":"Inspect fixture","command":if cfg!(windows) {"type result.txt"} else {"cat result.txt"},"workingDirectory":".","environment":{"QA_MARKER":"fixture-only-value"}}]
        })).unwrap()).unwrap();
        Self {
            service: ServerJobs::start(root).unwrap(),
            path,
            _data: data,
        }
    }
    fn plan(&self) -> Value {
        self.service
            .check(
                "verification_plan",
                json!({"workspaceId":"w","actionId":"read"}),
            )
            .unwrap()
    }
    fn start(&self, plan: &Value, id: &str) -> Result<Value> {
        self.service.check("verification_start",json!({"workspaceId":"w","actionId":"read","id":id,"timeoutSeconds":10,"stamp":plan["stamp"]}))
    }
    fn read(&self, id: &str) -> Value {
        for _ in 0..160 {
            let v = self
                .service
                .check(
                    "verification_read",
                    json!({"workspaceId":"w","id":id,"includeLog":true}),
                )
                .unwrap();
            if !v["job"]["finishedAt"].is_null() {
                return v;
            }
            thread::sleep(Duration::from_millis(40));
        }
        panic!("check did not finish");
    }
}
impl Drop for Node {
    fn drop(&mut self) {
        self.service.shutdown();
    }
}
#[test]
fn two_checkouts_run_the_same_revision_and_invalidate_only_the_changed_one() {
    let a = Node::create(None);
    let b = Node::create(Some(&a));
    let pa = a.plan();
    let pb = b.plan();
    assert_eq!(pa["version"], pb["version"]);
    assert_eq!(pa["version"]["dirty"], false);
    assert!(!pb.to_string().contains("fixture-only-value"));
    let id = "receipt-202612";
    a.start(&pa, id).unwrap();
    b.start(&pb, id).unwrap();
    for node in [&a, &b] {
        let r = node.read(id);
        assert_eq!(r["job"]["exitCode"], 0);
        assert_eq!(r["job"]["status"], "passed");
        assert_eq!(r["unchanged"], true);
        assert!(r["log"].as_str().unwrap().contains("verified-37"));
        let wrong = json!({"workspaceId":"foreign","id":id,"includeLog":true});
        assert!(node.service.check("verification_read", wrong).is_err());
        let no_log = node
            .service
            .check("verification_read", json!({"workspaceId":"w","id":id}))
            .unwrap();
        assert!(no_log.get("log").is_none());
    }
    std::fs::write(b.path.join("result.txt"), "different\n").unwrap();
    assert!(b.start(&pb, "another-check").is_err());
    assert_eq!(b.read(id)["current"]["dirty"], true);
    git(&b.path, &["commit", "-qam", "change"]);
    let old = b.read(id);
    assert_ne!(old["job"]["before"]["head"], old["current"]["head"]);
    assert_eq!(old["unchanged"], false);
    assert_eq!(a.read(id)["unchanged"], true);
    let newest = b.plan();
    b.start(&newest, "another-check").unwrap();
    assert!(b.read("another-check")["log"]
        .as_str()
        .unwrap()
        .contains("different"));
}
#[test]
fn verification_only_starts_saved_actions_and_checks_scope() {
    let node = Node::create(None);
    let catalog = node
        .service
        .check("verification_catalog", json!({"workspaceId":"w"}))
        .unwrap();
    assert_eq!(
        catalog["actions"],
        json!([{"id":"read","name":"Inspect fixture"}])
    );
    assert!(!catalog.to_string().contains("QA_MARKER"));
    let plan = node.plan();
    let injected = json!({"workspaceId":"w","actionId":"read","id":"extra-command","timeoutSeconds":20,"stamp":plan["stamp"],"command":"echo unexpected"});
    assert!(node.service.check("verification_start", injected).is_err());
    assert!(node
        .service
        .check("verification_anything", json!({"workspaceId":"w"}))
        .is_err());
    assert!(node
        .service
        .check(
            "verification_manage",
            json!({"workspaceId":"w","id":"missing","operation":"cancel"})
        )
        .is_err());
}

#[test]
fn status_allows_only_normalized_eol_differences_and_catches_index_changes() {
    let n = Node::create(None);
    git(&n.path, &["config", "core.autocrlf", "true"]);
    let tracked = n.path.join("result.txt");
    std::fs::write(&tracked, b"verified-37\r\n").unwrap();
    assert_eq!(n.plan()["version"]["dirty"], false);
    std::fs::write(&tracked, b"verified-37\n").unwrap();
    assert_eq!(n.plan()["version"]["dirty"], false);
    let new = n.path.join("extra.txt");
    std::fs::write(&new, b"not tracked\n").unwrap();
    assert_eq!(n.plan()["version"]["dirty"], true);
    std::fs::remove_file(new).unwrap();
    std::fs::write(&tracked, b"changed\n").unwrap();
    assert_eq!(n.plan()["version"]["dirty"], true);
    git(&n.path, &["add", "result.txt"]);
    std::fs::write(&tracked, b"verified-37\n").unwrap();
    // git diff HEAD is empty, but the index still has different content.
    assert_eq!(n.plan()["version"]["dirty"], true);
}

#[test]
fn desktop_failures_remain_reviewable_without_exhausting_execution_slots() {
    let mut node = Node::create(None);
    let plan = node.plan();
    node.start(&plan, "original-job").unwrap();
    node.read("original-job");
    node.service.shutdown();
    {
        let mut db = node.service.queue.lock().unwrap();
        let tx = db.transaction().unwrap();
        let (mut job, stamp) = one(&tx, "original-job").unwrap().unwrap();
        job.finish("failed", None);
        job.exit_code = Some(1);
        // Older builds held completed failures open until a client acknowledged
        // them. The original delivery draft or Fleet task may already be gone.
        for index in 0..MAX_OPEN {
            job.id = format!("old-failure-{index}");
            tx.execute(
                "INSERT INTO server_jobs (id,body,stamp,log,open) VALUES (?1,?2,?3,'prior result',1)",
                params![job.id, json!(job).to_string(), stamp],
            ).unwrap();
        }
        tx.commit().unwrap();
    }
    node.service = ServerJobs::start(node._data.path()).unwrap();
    node.start(&plan, "check-after-restart").unwrap();
    assert_eq!(node.read("check-after-restart")["job"]["status"], "passed");
    let failed = node.read("old-failure-0");
    assert_eq!(failed["log"], "prior result");
    assert_eq!(failed["job"]["status"], "failed");
    assert_eq!(failed["job"]["acknowledged"], false);
    node.service
        .check(
            "verification_manage",
            json!({"id":"old-failure-0","workspaceId":"w","operation":"acknowledge"}),
        )
        .unwrap();
    assert_eq!(node.read("old-failure-0")["job"]["acknowledged"], true);
}
