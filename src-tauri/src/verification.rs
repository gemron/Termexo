//! Single-consumer queue for saved, non-interactive actions on each host.
//! Never replay an uncertain step. In particular a reconnect is not a new submission.
use crate::database::{CommonAction, Workspace};
use crate::process::{
    hidden_command, isolate_process_tree, run_with_timeout, terminate_process_tree,
};
use crate::runtime::AppHandle;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, VecDeque},
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, String>;
const LOG_LIMIT: usize = 16 * 1024;
const MAX_OPEN: i64 = 80;
const SHELL: &str = if cfg!(windows) {
    "cmd.exe /D /S /C"
} else {
    "/bin/sh -c"
};
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn db_error(error: rusqlite::Error) -> String {
    tracing::warn!("server job storage: {error}");
    "Server queue storage unavailable".to_string()
}
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Version {
    head: Option<String>,
    dirty: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    id: String,
    workspace_id: String,
    workspace_name: String,
    action_id: String,
    action_name: String,
    timeout_seconds: u64,
    submitted_at: u64,
    started_at: Option<u64>,
    #[serde(default)]
    process_id: Option<u32>,
    finished_at: Option<u64>,
    status: String,
    checkpoint: String,
    exit_code: Option<i32>,
    before: Version,
    after: Option<Version>,
    acknowledged: bool,
    reason: Option<String>,
}
impl Job {
    fn finish(&mut self, status: &str, reason: Option<&str>) {
        self.status = status.into();
        self.reason = reason.map(str::to_owned);
        self.finished_at = Some(now());
    }
    fn occupies_slot(&self) -> bool {
        // The standalone queue doubles as an inbox. Desktop receipts are
        // addressed by ID from separate clients, which can lose their draft.
        // A finished desktop job must never depend on that client returning.
        self.finished_at.is_none() || (!cfg!(feature = "desktop") && self.needs_attention())
    }
    fn needs_attention(&self) -> bool {
        !self.acknowledged
            && matches!(
                self.status.as_str(),
                "failed" | "timeout" | "interrupted" | "changed"
            )
    }
}

struct Plan {
    workspace_name: String,
    cwd: PathBuf,
    action: CommonAction,
    version: Version,
    stamp: String,
}

fn version(cwd: &Path) -> Version {
    let git = |args: &[&str]| {
        let mut cmd = hidden_command("git");
        cmd.current_dir(cwd)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .args(["-c", "core.fsmonitor=false"])
            .args(args);
        run_with_timeout(&mut cmd, Duration::from_secs(5))
            .ok()
            .filter(|o| o.status.success())
    };
    let head = git(&["rev-parse", "--verify", "HEAD"])
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned());
    let dirty = head
        .as_ref()
        .and_then(|_| git(&["status", "--porcelain=v1", "--untracked-files=normal"]))
        .map(|o| {
            if o.stdout.is_empty() {
                return false;
            }
            // Generators on Windows can write LF into a CRLF checkout. Git may
            // report a stat-only modification even when the normalized blob is
            // identical. Never dismiss untracked files, conflicts or staged edits.
            let only_modified = o
                .stdout
                .split(|b| *b == b'\n')
                .filter(|line| !line.is_empty())
                .all(|line| line.starts_with(b" M "));
            !only_modified
                || git(&[
                    "diff",
                    "--quiet",
                    "--no-ext-diff",
                    "--ignore-submodules=none",
                    "HEAD",
                    "--",
                ])
                .is_none()
        });
    Version { head, dirty }
}

struct Queue {
    db: Mutex<Connection>,
    stopping: AtomicBool,
}

impl Queue {
    fn lock(&self) -> Result<MutexGuard<'_, Connection>> {
        self.db
            .lock()
            .map_err(|_| "Server queue unavailable".into())
    }
    fn workspace(&self, workspace_id: &str) -> Result<Workspace> {
        let snapshot: String = self
            .lock()?
            .query_row(
                "SELECT layout_json FROM workspaces WHERE id=?1",
                [workspace_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .ok_or("Workspace no longer exists")?;
        let workspace: Workspace =
            serde_json::from_str(&snapshot).map_err(|_| "Could not read workspace")?;
        if workspace.id != workspace_id {
            return Err("Workspace identity changed".into());
        }
        Ok(workspace)
    }
    fn plan(&self, workspace_id: &str, action_id: &str) -> Result<Plan> {
        let workspace = self.workspace(workspace_id)?;
        let mut actions = workspace
            .common_actions
            .into_iter()
            .filter(|a| a.id == action_id);
        let action = actions
            .next()
            .ok_or("Save the action to this workspace first")?;
        if actions.next().is_some()
            || action.command.trim().is_empty()
            || action.command.contains('\0')
            || action.command.len() > 32_768
            || action.name.len() > 512
            || workspace.name.len() > 512
        {
            return Err("Invalid or ambiguous action".into());
        }
        crate::commands::terminal::validate_terminal_environment(&action.environment)?;
        let root = Path::new(&workspace.project_path);
        if !root.is_absolute() {
            return Err("Expected an absolute workspace path".into());
        }
        let root = root
            .canonicalize()
            .map_err(|_| "Workspace directory unavailable")?;
        let cwd = root
            .join(&action.working_directory)
            .canonicalize()
            .map_err(|_| "Action directory unavailable")?;
        if !cwd.is_dir() || !cwd.starts_with(&root) {
            return Err("Choose a directory within the workspace".into());
        }
        let version = version(&cwd);
        let env = action.environment.iter().collect::<BTreeMap<_, _>>();
        // Include environment values in the equality check, never copy them into job records.
        let bytes = serde_json::to_vec(&(
            workspace_id,
            action_id,
            &workspace.name,
            &action.name,
            &action.command,
            root,
            &cwd,
            env,
            &version,
            SHELL,
        ))
        .map_err(|_| "Invalid action configuration")?;
        let stamp = format!("{:x}", Sha256::digest(bytes));
        Ok(Plan {
            workspace_name: workspace.name,
            action,
            cwd,
            version,
            stamp,
        })
    }
}

fn one(db: &Connection, id: &str) -> Result<Option<(Job, String)>> {
    db.query_row(
        "SELECT body,stamp FROM server_jobs WHERE id=?1",
        [id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )
    .optional()
    .map_err(db_error)?
    .map(|(body, stamp)| Ok((decode(&body)?, stamp)))
    .transpose()
}
fn decode(s: &str) -> Result<Job> {
    serde_json::from_str(s).map_err(|_| "Unreadable queue entry".into())
}
fn list(db: &Connection, sql: &str) -> Result<Vec<Job>> {
    let mut stmt = db.prepare(sql).map_err(db_error)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(db_error)?;
    rows.map(|r| decode(&r.map_err(db_error)?)).collect()
}
fn update(db: &Connection, job: &Job, log: Option<&str>) -> Result<()> {
    let body = serde_json::to_string(job).map_err(|_| "Invalid job")?;
    let changed = db
        .execute(
            "UPDATE server_jobs SET body=?2,log=coalesce(?3,log),open=?4 WHERE id=?1",
            params![job.id, body, log, job.occupies_slot()],
        )
        .map_err(db_error)?;
    if changed == 1 {
        Ok(())
    } else {
        Err("Job no longer exists".into())
    }
}

#[derive(Clone)]
pub(crate) struct ServerJobs {
    queue: Arc<Queue>,
    wake: mpsc::SyncSender<()>,
    worker: Arc<Mutex<Option<thread::JoinHandle<()>>>>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Prepare {
        workspace_id: String,
        action_id: String,
    },
    Enqueue {
        id: String,
        workspace_id: String,
        action_id: String,
        stamp: String,
        timeout_seconds: u64,
    },
    Cancel {
        id: String,
    },
    Acknowledge {
        id: String,
    },
    Log {
        id: String,
    },
}

#[cfg(not(feature = "desktop"))]
pub(crate) fn is_command(command: &str) -> bool {
    matches!(command, "list_server_jobs" | "control_server_job")
}
#[cfg(not(feature = "desktop"))]
pub(crate) async fn dispatch(
    app: &AppHandle,
    command: String,
    args: Value,
) -> std::result::Result<Value, Value> {
    let jobs = app.state::<ServerJobs>().inner().clone();
    tokio::task::spawn_blocking(move || {
        if command == "list_server_jobs" {
            jobs.list()
        } else {
            let req = serde_json::from_value(args).map_err(|_| "Invalid server job request")?;
            jobs.control(req)
        }
    })
    .await
    .map_err(|_| json!("Server queue unavailable"))?
    .map_err(Value::String)
}

impl ServerJobs {
    pub(crate) fn start(root: &Path) -> Result<Self> {
        let mut db = Connection::open(root.join("agentdock.db")).map_err(db_error)?;
        db.busy_timeout(Duration::from_secs(5)).map_err(db_error)?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS server_jobs (
            id TEXT PRIMARY KEY,body TEXT NOT NULL,stamp TEXT NOT NULL,log TEXT NOT NULL DEFAULT '',open INTEGER NOT NULL DEFAULT 1);
            CREATE INDEX IF NOT EXISTS server_jobs_open ON server_jobs(open);").map_err(db_error)?;
        let tx = db.transaction().map_err(db_error)?;
        for mut job in list(&tx, "SELECT body FROM server_jobs WHERE open=1")? {
            if job.finished_at.is_none() {
                job.finish("interrupted", Some("restart"));
            } else if job.occupies_slot() {
                continue;
            }
            // Reconcile completed records left open by an earlier version.
            // Keep their original status, log and acknowledgement.
            update(&tx, &job, None)?;
        }
        tx.commit().map_err(db_error)?;
        let queue = Arc::new(Queue {
            db: Mutex::new(db),
            stopping: AtomicBool::new(false),
        });
        let (wake, rx) = mpsc::sync_channel(1);
        let q = queue.clone();
        let worker = thread::Builder::new()
            .name("server-jobs".into())
            .spawn(move || {
                while rx.recv().is_ok() {
                    while !q.stopping.load(Ordering::Acquire) {
                        match q.next() {
                            Ok(true) => continue,
                            Ok(false) => break,
                            Err(err) => {
                                // Do not try another command if we cannot durably record its predecessor.
                                tracing::error!("Pausing server queue: {err}");
                                q.stopping.store(true, Ordering::Release);
                                return;
                            }
                        }
                    }
                    if q.stopping.load(Ordering::Acquire) {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            queue,
            wake,
            worker: Arc::new(Mutex::new(Some(worker))),
        })
    }
    pub(crate) fn shutdown(&self) {
        self.queue.stopping.store(true, Ordering::Release);
        let _ = self.wake.try_send(());
        if let Ok(mut slot) = self.worker.lock() {
            if let Some(worker) = slot.take() {
                let _ = worker.join();
            }
        }
    }
    #[cfg(not(feature = "desktop"))]
    fn list(&self) -> Result<Value> {
        let db = self.queue.lock()?;
        let jobs = list(
            &db,
            "SELECT body FROM server_jobs ORDER BY open DESC, rowid DESC LIMIT 120",
        )?;
        Ok(json!({"jobs":jobs,"paused":self.queue.stopping.load(Ordering::Acquire)}))
    }
    fn control(&self, req: Request) -> Result<Value> {
        let find = |db: &Connection, id: &str| {
            one(db, id)?
                .map(|pair| pair.0)
                .ok_or_else(|| "Job no longer exists".to_string())
        };
        match req {
            Request::Prepare {
                workspace_id,
                action_id,
            } => {
                let plan = self.queue.plan(&workspace_id, &action_id)?;
                let mut names: Vec<_> = plan.action.environment.keys().collect();
                names.sort();
                Ok(
                    json!({"workspaceId":workspace_id,"workspaceName":plan.workspace_name,
                  "actionId":action_id,"actionName":plan.action.name,"command":plan.action.command,
                  "directory":plan.cwd,"environmentNames":names,"shell":SHELL,"version":plan.version,"stamp":plan.stamp}),
                )
            }
            Request::Enqueue {
                id,
                workspace_id,
                action_id,
                stamp,
                timeout_seconds,
            } => {
                if !(8..=96).contains(&id.len())
                    || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    || !(1..=7200).contains(&timeout_seconds)
                    || workspace_id.len() > 512
                    || action_id.len() > 512
                {
                    return Err("Invalid job ID or time limit".into());
                }
                let existing = |db: &Connection| -> Result<Option<Value>> {
                    if let Some((old, fingerprint)) = one(db, &id)? {
                        if old.workspace_id == workspace_id
                            && old.action_id == action_id
                            && fingerprint == stamp
                            && timeout_seconds == old.timeout_seconds
                        {
                            return Ok(Some(json!(old)));
                        }
                        return Err("This request ID is already in use".into());
                    }
                    Ok(None)
                };
                {
                    let db = self.queue.lock()?;
                    if let Some(job) = existing(&db)? {
                        return Ok(job);
                    }
                }
                let plan = self.queue.plan(&workspace_id, &action_id)?;
                if plan.stamp != stamp {
                    return Err("The action or checkout changed. Preview again.".into());
                }
                let mut db = self.queue.lock()?;
                if self.queue.stopping.load(Ordering::Acquire) {
                    return Err("Server queue paused".into());
                }
                let tx = db.transaction().map_err(db_error)?;
                if let Some(job) = existing(&tx)? {
                    return Ok(job);
                }
                let count: i64 = tx
                    .query_row("SELECT count(*) FROM server_jobs WHERE open=1", [], |r| {
                        r.get(0)
                    })
                    .map_err(db_error)?;
                if count >= MAX_OPEN {
                    return Err("Queue full. Review outstanding jobs first.".into());
                }
                let job = Job {
                    id,
                    workspace_id,
                    workspace_name: plan.workspace_name,
                    action_id,
                    action_name: plan.action.name,
                    timeout_seconds,
                    submitted_at: now(),
                    started_at: None,
                    process_id: None,
                    finished_at: None,
                    status: "queued".into(),
                    checkpoint: "waiting".into(),
                    exit_code: None,
                    before: plan.version,
                    after: None,
                    acknowledged: false,
                    reason: None,
                };
                tx.execute(
                    "INSERT INTO server_jobs (id,body,stamp) VALUES (?1,?2,?3)",
                    params![job.id, json!(job).to_string(), stamp],
                )
                .map_err(db_error)?;
                // Retain request IDs to safely de-duplicate even delayed retries. Prune old logs.
                tx.execute(
                    "UPDATE server_jobs SET log='' WHERE open=0 AND log!='' AND rowid NOT IN (
                        SELECT rowid FROM server_jobs WHERE open=0 ORDER BY rowid DESC LIMIT 120)",
                    [],
                )
                .map_err(db_error)?;
                tx.commit().map_err(db_error)?;
                let _ = self.wake.try_send(());
                Ok(json!(job))
            }
            Request::Log { id } => {
                let db = self.queue.lock()?;
                let log: String = db
                    .query_row("SELECT log FROM server_jobs WHERE id=?1", [id], |r| {
                        r.get(0)
                    })
                    .optional()
                    .map_err(db_error)?
                    .ok_or("Job no longer exists")?;
                Ok(json!(log))
            }
            Request::Acknowledge { id } => {
                let db = self.queue.lock()?;
                let mut job = find(&db, &id)?;
                if !job.needs_attention() && !job.acknowledged {
                    return Err("Nothing to acknowledge".into());
                }
                job.acknowledged = true;
                update(&db, &job, None)?;
                Ok(json!(job))
            }
            Request::Cancel { id } => {
                let db = self.queue.lock()?;
                let mut job = find(&db, &id)?;
                match job.status.as_str() {
                    "queued" => job.finish("cancelled", None),
                    "running" => job.status = "stopping".into(),
                    "stopping" | "cancelled" => {}
                    _ => return Err("Job already finished".into()),
                }
                update(&db, &job, None)?;
                Ok(json!(job))
            }
        }
    }
}

impl Queue {
    fn next(&self) -> Result<bool> {
        let (mut job, stamp) = {
            let db = self.lock()?;
            let Some(mut job) = list(
                &db,
                "SELECT body FROM server_jobs WHERE open=1 AND json_extract(body,'$.status')='queued'
                 ORDER BY rowid LIMIT 1",
            )?.pop() else {
                return Ok(false);
            };
            let (_, stamp) = one(&db, &job.id)?.ok_or("Missing job")?;
            job.status = "running".into();
            job.checkpoint = "preflight".into();
            update(&db, &job, None)?;
            (job, stamp)
        };
        let plan = self.plan(&job.workspace_id, &job.action_id);
        let (plan, mut child) = {
            let db = self.lock()?;
            if self.stopping.load(Ordering::Acquire) {
                job.finish("interrupted", Some("shutdown"));
            } else if one(&db, &job.id)?.is_some_and(|(j, _)| j.status == "stopping") {
                job.finish("cancelled", None);
            } else if !plan.as_ref().is_ok_and(|p| p.stamp == stamp) {
                job.after = plan.as_ref().ok().map(|p| p.version.clone());
                job.finish(
                    "changed",
                    Some(if plan.is_err() {
                        "unavailable"
                    } else {
                        "stale"
                    }),
                );
            }
            if job.finished_at.is_some() {
                update(&db, &job, None)?;
                return Ok(true);
            }
            let plan = plan?;
            job.checkpoint = "executing".into();
            job.started_at = Some(now());
            update(&db, &job, None)?;
            let mut command = hidden_command(if cfg!(windows) { "cmd.exe" } else { "/bin/sh" });
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.raw_arg(format!("/D /S /C \"{}\"", plan.action.command));
            }
            #[cfg(not(windows))]
            command.args(["-c", &plan.action.command]);
            command
                .current_dir(&plan.cwd)
                .envs(&plan.action.environment)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            isolate_process_tree(&mut command);
            match command.spawn() {
                Ok(mut child) => {
                    // A PID is a hint for manual inspection only. Never use it to
                    // resume or kill a process after a restart (it can be reused).
                    job.process_id = Some(child.id());
                    if let Err(error) = update(&db, &job, None) {
                        terminate_process_tree(&mut child);
                        return Err(error);
                    }
                    (plan, child)
                }
                Err(_) => {
                    job.finish("failed", Some("launch"));
                    update(&db, &job, None)?;
                    return Ok(true);
                }
            }
        };
        let start = Instant::now();
        let output = Arc::new(Mutex::new(VecDeque::<u8>::with_capacity(LOG_LIMIT)));
        let stdout = drain(child.stdout.take(), output.clone());
        let stderr = drain(child.stderr.take(), output.clone());
        let mut poll = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    job.exit_code = status.code();
                    job.checkpoint = "finished".into();
                    job.finish(if status.success() { "passed" } else { "failed" }, None);
                    #[cfg(unix)]
                    terminate_process_tree(&mut child);
                    break;
                }
                Ok(None) => {}
                Err(_) => job.finish("interrupted", Some("process")),
            }
            if self.stopping.load(Ordering::Acquire) {
                job.finish("interrupted", Some("shutdown"));
            } else if start.elapsed() >= Duration::from_secs(job.timeout_seconds) {
                job.finish("timeout", None);
            } else if poll.elapsed() >= Duration::from_millis(150) {
                match self.lock().and_then(|db| one(&db, &job.id)) {
                    Ok(Some((j, _))) if j.status != "stopping" => {}
                    Ok(Some(_)) => job.finish("cancelled", None),
                    _ => job.finish("interrupted", Some("storage")),
                }
                poll = Instant::now();
            }
            if job.finished_at.is_some() {
                terminate_process_tree(&mut child);
                break;
            }
            thread::sleep(Duration::from_millis(40));
        }
        // Bound waits even when an unsupported detached process inherited a pipe.
        let drain_start = Instant::now();
        while !stdout.is_finished() || !stderr.is_finished() {
            if drain_start.elapsed() > Duration::from_millis(600) {
                if job.status == "passed" {
                    job.finish("interrupted", Some("pipes"));
                }
                break;
            }
            thread::sleep(Duration::from_millis(15));
        }
        let log = tail(&output, &plan.action);
        job.after = Some(version(&plan.cwd));
        if job.status == "passed" && job.after.as_ref() != Some(&job.before) {
            job.finish("changed", Some("checkout"));
        }
        let db = self.lock()?;
        update(&db, &job, Some(&log))?;
        Ok(true)
    }
}
type Output = Arc<Mutex<VecDeque<u8>>>;
fn drain(stream: Option<impl Read + Send + 'static>, output: Output) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let Some(mut reader) = stream else {
            return;
        };
        let mut buf = [0u8; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            let Ok(mut bytes) = output.lock() else {
                break;
            };
            let excess = (bytes.len() + n).saturating_sub(LOG_LIMIT);
            bytes.drain(..excess);
            bytes.extend(&buf[..n]);
        }
    })
}
fn tail(output: &Output, action: &CommonAction) -> String {
    let mut text = output
        .lock()
        .map(|mut b| String::from_utf8_lossy(b.make_contiguous()).into_owned())
        .unwrap_or_default();
    let mut values: Vec<_> = action
        .environment
        .values()
        .filter(|v| !v.is_empty())
        .collect();
    values.sort_by_key(|v| std::cmp::Reverse(v.len()));
    for value in values {
        text = text.replace(value, "•");
    }
    text.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .take(LOG_LIMIT)
        .collect()
}

#[cfg(feature = "desktop")]
pub(crate) mod desktop;
#[cfg(all(test, not(feature = "desktop")))]
mod headless_tests;
