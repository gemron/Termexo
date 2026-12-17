mod revisions;
pub mod watch;

use revisions::collect_history;
pub use revisions::{BranchComparison, CommitDetails, HistoryCursor, RevisionRange};

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{Read, Take};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use serde::Serialize;

use crate::database::WorkspaceDatabase;
use crate::process::{hidden_command, run_with_timeout};

const GIT_TIMEOUT: Duration = Duration::from_secs(8);
const DEFAULT_COMMIT_LIMIT: usize = 40;
const MAX_COMMIT_LIMIT: usize = 100;
const MAX_FILE_BYTES: usize = 1024 * 1024;
const MAX_PREVIEW_LINES: usize = 5_000;
const MAX_BASELINE_FILES: usize = 256;
const MAX_BASELINE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SessionKey {
    terminal_id: String,
    runtime_revision: u64,
}

#[derive(Debug, Clone)]
struct SessionBaseline {
    workspace_id: String,
    root: PathBuf,
    head: Option<String>,
    dirty_files: HashMap<String, BaselineFile>,
    /// Already dirty at launch, but too large to keep full contents in memory.
    unsnapshotted_paths: HashMap<String, Option<FileStamp>>,
    repository_missing_at_start: bool,
    snapshot_truncated: bool,
}

#[derive(Debug, Clone)]
struct BaselineFile {
    change: RepositoryChange,
    content: Vec<u8>,
    content_fingerprint: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct FileStamp {
    len: u64,
    modified: Option<SystemTime>,
}

#[derive(Debug, Clone)]
pub struct RepositoryTarget {
    pub workspace_id: String,
    pub terminal_id: String,
    pub runtime_revision: u64,
    /// A folder explicitly opened in the Git view has no terminal or session baseline.
    pub directory: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryOverview {
    pub available: bool,
    pub diagnostic: String,
    pub root: String,
    pub branch: String,
    pub detached: bool,
    pub head: Option<String>,
    pub baseline_head: Option<String>,
    pub baseline_captured: bool,
    pub history_rewritten: bool,
    pub changes: Vec<RepositoryChange>,
    pub commits: Vec<RepositoryCommit>,
    /// Whether the backend is watching this repository, so the UI can stop polling for it.
    pub watched: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryChange {
    pub path: String,
    pub old_path: Option<String>,
    pub index_status: String,
    pub worktree_status: String,
    pub untracked: bool,
    pub committed: bool,
    pub pre_existing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_version: Option<String>,
}

impl RepositoryOverview {
    /// A second edit to a modified file does not change its porcelain status. Check only
    /// the file being viewed, and only after matching it against this repository's changes.
    pub fn mark_selected_file(&mut self, selected: Option<&str>) {
        let Some(change) = self
            .changes
            .iter_mut()
            .find(|change| selected.is_none_or(|path| path == change.path))
        else {
            return;
        };
        let mut version = DefaultHasher::new();
        worktree_stamp(Path::new(&self.root), &change.path).hash(&mut version);
        change.worktree_version = Some(format!("{:x}", version.finish()));
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryCommit {
    pub oid: String,
    pub short_oid: String,
    pub parent_oids: Vec<String>,
    pub decorations: Vec<String>,
    pub author: String,
    pub committed_at: i64,
    pub summary: String,
    pub in_session: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryBranch {
    pub reference: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryHistory {
    pub branches: Vec<RepositoryBranch>,
    pub commits: Vec<RepositoryCommit>,
    pub next: Option<HistoryCursor>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryDiff {
    pub path: String,
    pub old_text: String,
    pub new_text: String,
    pub binary: bool,
    pub truncated: bool,
}

/// What a session's overview derives from HEAD alone. The poll runs every few seconds while
/// HEAD moves once per commit, so this is computed on a change of HEAD and reused until the next.
#[derive(Clone)]
struct HeadDerived {
    history_rewritten: bool,
    committed_changes: Vec<RepositoryChange>,
    /// Kept at `MAX_COMMIT_LIMIT` so one entry serves whatever limit a caller asks for.
    commits: Vec<RepositoryCommit>,
}

struct DerivedEntry {
    head: Option<String>,
    value: HeadDerived,
}

#[derive(Default)]
pub struct RepositoryManager {
    baselines: Mutex<HashMap<SessionKey, Arc<SessionBaseline>>>,
    /// Directory → repository root. Resolving it costs a `git rev-parse`, and on a machine where
    /// starting git takes 150 ms that was a fifth of every poll for an answer that never changes.
    roots: Mutex<HashMap<PathBuf, PathBuf>>,
    derived: Mutex<HashMap<SessionKey, DerivedEntry>>,
}

impl RepositoryManager {
    /// Captures repository identity before the PTY can modify the working tree. Git failures must
    /// never prevent a terminal from starting, so the caller deliberately ignores the result.
    pub fn capture_baseline(
        &self,
        workspace_id: Option<&str>,
        terminal_id: &str,
        runtime_revision: u64,
        working_directory: &str,
    ) -> Result<(), String> {
        let Some(workspace_id) = workspace_id.filter(|value| !value.trim().is_empty()) else {
            return Ok(());
        };
        let key = SessionKey {
            terminal_id: terminal_id.to_owned(),
            runtime_revision,
        };
        {
            let mut baselines = self
                .baselines
                .lock()
                .map_err(|_| "Git 会话基线锁已损坏。".to_owned())?;
            if baselines.contains_key(&key) {
                return Ok(());
            }
            if let Some(existing) = baselines
                .iter()
                .find(|(candidate, baseline)| {
                    candidate.terminal_id == terminal_id && baseline.workspace_id == workspace_id
                })
                .map(|(_, baseline)| Arc::clone(baseline))
            {
                baselines.retain(|candidate, _| candidate.terminal_id != terminal_id);
                baselines.insert(key, existing);
                return Ok(());
            }
        }
        // A restored terminal has a revision above zero. After the app itself restarts its
        // in-memory baseline is gone; capturing the already dirty tree now would make every
        // existing change disappear on the next overview refresh. With no earlier baseline,
        // overview falls back to the worktree diff against HEAD.
        if runtime_revision > 0 {
            return Ok(());
        }
        let directory = PathBuf::from(working_directory);
        let discovered_root = repository_root(&directory)?;
        let repository_missing_at_start = discovered_root.is_none();
        let root = discovered_root.unwrap_or_else(|| directory.clone());
        let head = if repository_missing_at_start {
            None
        } else {
            current_head(&root)?
        };
        let mut dirty_files = HashMap::new();
        let mut unsnapshotted_paths = HashMap::new();
        let mut snapshot_bytes = 0usize;
        let mut snapshot_truncated = false;
        if !repository_missing_at_start {
            for change in collect_worktree_changes(&root, &HashSet::new())? {
                let path = change.path.clone();
                if dirty_files.len() >= MAX_BASELINE_FILES {
                    snapshot_truncated = true;
                    unsnapshotted_paths.insert(path.clone(), worktree_stamp(&root, &path));
                    continue;
                }
                let content = read_worktree_file(&root, &path)?;
                if content.len() > MAX_FILE_BYTES
                    || snapshot_bytes.saturating_add(content.len()) > MAX_BASELINE_BYTES
                {
                    snapshot_truncated = true;
                    unsnapshotted_paths.insert(path.clone(), worktree_stamp(&root, &path));
                    continue;
                }
                snapshot_bytes += content.len();
                let content_fingerprint = worktree_fingerprint_from_content(&root, &path, &content);
                dirty_files.insert(
                    path,
                    BaselineFile {
                        change,
                        content,
                        content_fingerprint,
                    },
                );
            }
        }
        let baseline = SessionBaseline {
            workspace_id: workspace_id.to_owned(),
            root,
            head,
            dirty_files,
            unsnapshotted_paths,
            repository_missing_at_start,
            snapshot_truncated,
        };
        let mut baselines = self
            .baselines
            .lock()
            .map_err(|_| "Git 会话基线锁已损坏。".to_owned())?;
        baselines.retain(|candidate, _| candidate.terminal_id != terminal_id);
        baselines.insert(key, Arc::new(baseline));
        Ok(())
    }

    pub fn remove_terminal(&self, terminal_id: &str) {
        if let Ok(mut baselines) = self.baselines.lock() {
            baselines.retain(|key, _| key.terminal_id != terminal_id);
        }
        if let Ok(mut derived) = self.derived.lock() {
            derived.retain(|key, _| key.terminal_id != terminal_id);
        }
    }

    /// The repository root for a directory, resolved through git once and remembered after.
    fn cached_repository_root(&self, directory: &Path) -> Result<Option<PathBuf>, String> {
        if let Ok(roots) = self.roots.lock() {
            if let Some(root) = roots.get(directory) {
                return Ok(Some(root.clone()));
            }
        }
        let root = repository_root(directory)?;
        if let (Some(root), Ok(mut roots)) = (root.as_ref(), self.roots.lock()) {
            roots.insert(directory.to_path_buf(), root.clone());
        }
        Ok(root)
    }

    /// Drops a remembered root after git failed there, so the next poll resolves it afresh.
    fn forget_repository_root(&self, directory: &Path) {
        if let Ok(mut roots) = self.roots.lock() {
            roots.remove(directory);
        }
    }

    /// Everything the overview derives from HEAD, from the cache while HEAD has not moved.
    ///
    /// A miss costs up to four git processes (ancestry, session commits, committed changes, the
    /// log); a hit costs nothing, and hits are the normal case between commits.
    #[allow(clippy::too_many_arguments)]
    fn head_derived(
        &self,
        key: SessionKey,
        root: &Path,
        baseline_head: Option<&str>,
        head: Option<&str>,
        has_baseline: bool,
        pre_existing: &HashSet<String>,
    ) -> Result<HeadDerived, String> {
        if let Ok(derived) = self.derived.lock() {
            if let Some(entry) = derived.get(&key) {
                if entry.head.as_deref() == head {
                    return Ok(entry.value.clone());
                }
            }
        }
        let history_rewritten = match (baseline_head, head) {
            (Some(base), Some(current)) if base != current => !is_ancestor(root, base, current),
            _ => false,
        };
        let session_oids = if history_rewritten || !has_baseline {
            HashSet::new()
        } else {
            commits_since(root, baseline_head, head)?
        };
        let committed_changes = match (baseline_head, head) {
            (Some(base), Some(current)) => committed_changes(root, base, current, pre_existing)?,
            (None, Some(current)) if has_baseline => {
                initial_commit_changes(root, current, pre_existing)?
            }
            _ => Vec::new(),
        };
        let commits =
            collect_commits(root, MAX_COMMIT_LIMIT, &session_oids, &[]).unwrap_or_default();
        let value = HeadDerived {
            history_rewritten,
            committed_changes,
            commits,
        };
        if let Ok(mut derived) = self.derived.lock() {
            derived.insert(
                key,
                DerivedEntry {
                    head: head.map(str::to_owned),
                    value: value.clone(),
                },
            );
        }
        Ok(value)
    }

    fn target_root(
        &self,
        target: &RepositoryTarget,
        directory: &Path,
    ) -> Result<Option<PathBuf>, String> {
        // An explicit folder must never silently pick a neighbouring project under it.
        // Resolve it again on each request in case it has moved or become a nested repo.
        if target.directory.is_some() {
            return Ok(direct_repository_root(directory));
        }
        self.cached_repository_root(directory)
    }

    pub fn overview(
        &self,
        target: &RepositoryTarget,
        database: &WorkspaceDatabase,
        commit_limit: Option<usize>,
    ) -> Result<RepositoryOverview, String> {
        let (directory, baseline) = self.resolve_target(target, database)?;
        let Some(root) = self.target_root(target, &directory)? else {
            return Ok(unavailable_overview(if target.directory.is_some() {
                "所选目录不在 Git 工作树中，请选择仓库根目录或其子目录。"
            } else {
                "当前终端目录不是 Git 工作树。"
            }));
        };
        let baseline = baseline.filter(|item| {
            item.root == root || (item.repository_missing_at_start && root.starts_with(&item.root))
        });
        let pre_existing: HashSet<String> = baseline
            .as_ref()
            .map(|item| {
                item.dirty_files
                    .keys()
                    .chain(item.unsnapshotted_paths.keys())
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();

        // One process where there were three: HEAD, the branch and the working tree all come
        // out of a single porcelain v2 status.
        let status = match collect_status_snapshot(&root, &pre_existing) {
            Ok(status) => status,
            Err(error) => {
                // The repository may have moved or gone; the next poll resolves it afresh.
                self.forget_repository_root(&directory);
                return Err(error);
            }
        };
        let head = status.head;
        let baseline_head = baseline.as_ref().and_then(|item| item.head.clone());
        let derived = if target.directory.is_some() {
            // The commit graph has its own paged query. Keep folder reads out of both
            // the terminal's HEAD cache and the inspector's session commit list.
            HeadDerived {
                history_rewritten: false,
                committed_changes: Vec::new(),
                commits: Vec::new(),
            }
        } else {
            self.head_derived(
                SessionKey {
                    terminal_id: target.terminal_id.clone(),
                    runtime_revision: target.runtime_revision,
                },
                &root,
                baseline_head.as_deref(),
                head.as_deref(),
                baseline.is_some(),
                &pre_existing,
            )?
        };

        let mut changes = status.changes;
        if let Some(baseline) = baseline.as_ref() {
            retain_session_worktree_changes(&root, baseline, &mut changes);
        }
        merge_change_sets(derived.committed_changes, &mut changes);
        changes.sort_by(|left, right| left.path.cmp(&right.path));

        let limit = commit_limit
            .unwrap_or(DEFAULT_COMMIT_LIMIT)
            .clamp(1, MAX_COMMIT_LIMIT);
        let mut diagnostic: String = if derived.history_rewritten {
            "当前 HEAD 已不再包含会话启动时的提交，变更列表仍按两个版本比较。".into()
        } else if baseline.is_some() {
            "显示当前终端会话启动以来的仓库差异。".into()
        } else if target.directory.is_some() {
            "显示所选仓库工作树相对 HEAD 的差异。".into()
        } else {
            "未找到当前终端的启动基线，显示工作树相对 HEAD 的差异。".into()
        };
        if baseline
            .as_ref()
            .is_some_and(|item| item.snapshot_truncated)
        {
            diagnostic.push_str(
                " 启动时部分文件超出快照限制，后续修改按文件大小和时间判断；其他文件仍正常统计。",
            );
        }
        Ok(RepositoryOverview {
            available: true,
            diagnostic,
            root: root.to_string_lossy().into_owned(),
            branch: status.branch,
            detached: status.detached,
            head,
            baseline_head,
            baseline_captured: baseline.is_some(),
            history_rewritten: derived.history_rewritten,
            changes,
            commits: derived.commits.into_iter().take(limit).collect(),
            watched: false,
        })
    }

    pub fn history(
        &self,
        target: &RepositoryTarget,
        database: &WorkspaceDatabase,
        branch: Option<&str>,
        cursor: Option<&HistoryCursor>,
        commit_limit: Option<usize>,
    ) -> Result<RepositoryHistory, String> {
        let (directory, baseline) = self.resolve_target(target, database)?;
        let root = self
            .target_root(target, &directory)?
            .ok_or_else(|| "当前目录不是 Git 工作树。".to_owned())?;
        let head = current_head(&root)?;
        let baseline = baseline.as_ref().filter(|item| {
            item.root == root || (item.repository_missing_at_start && root.starts_with(&item.root))
        });
        let baseline_head = baseline.and_then(|item| item.head.as_deref());
        let history_rewritten = matches!(
            (baseline_head, head.as_deref()),
            (Some(base), Some(current)) if base != current && !is_ancestor(&root, base, current)
        );
        let session_oids = if baseline.is_some() && !history_rewritten {
            commits_since(&root, baseline_head, head.as_deref())?
        } else {
            HashSet::new()
        };
        collect_history(
            &root,
            head.as_deref(),
            branch,
            cursor,
            commit_limit
                .unwrap_or(DEFAULT_COMMIT_LIMIT)
                .clamp(1, MAX_COMMIT_LIMIT),
            &session_oids,
        )
    }

    pub fn diff(
        &self,
        target: &RepositoryTarget,
        database: &WorkspaceDatabase,
        requested_path: &str,
    ) -> Result<RepositoryDiff, String> {
        let overview = self.overview(target, database, Some(1))?;
        if !overview.available {
            return Err(overview.diagnostic);
        }
        let change = overview
            .changes
            .iter()
            .find(|change| change.path == requested_path)
            .ok_or_else(|| "只能查看当前变更列表中的文件。".to_owned())?;
        validate_relative_path(&change.path)?;
        let root = PathBuf::from(&overview.root);
        let old_path = change.old_path.as_deref().unwrap_or(&change.path);
        let (_, baseline) = self.resolve_target(target, database)?;
        let baseline_content_missing = baseline.as_ref().is_some_and(|item| {
            item.unsnapshotted_paths.contains_key(old_path)
                || item.unsnapshotted_paths.contains_key(&change.path)
        });
        let baseline_file = baseline.as_ref().and_then(|item| {
            item.dirty_files
                .get(old_path)
                .or_else(|| item.dirty_files.get(&change.path))
        });
        let (old_bytes, old_truncated) = if let Some(file) = baseline_file {
            (file.content.clone(), file.content.len() > MAX_FILE_BYTES)
        } else {
            let old_revision = if overview.baseline_captured {
                overview.baseline_head.as_deref()
            } else {
                overview.head.as_deref()
            };
            match old_revision {
                Some(revision) => read_git_blob(&root, revision, old_path)?,
                None => (Vec::new(), false),
            }
        };
        let new_bytes = read_worktree_file(&root, &change.path)?;
        let binary = (old_truncated && old_bytes.is_empty())
            || old_bytes.contains(&0)
            || new_bytes.contains(&0);
        let new_truncated = new_bytes.len() > MAX_FILE_BYTES;
        let (old_bytes, old_lines_truncated) = truncate_preview_lines(old_bytes);
        let (new_bytes, new_lines_truncated) = truncate_preview_lines(new_bytes);
        Ok(RepositoryDiff {
            path: change.path.clone(),
            old_text: if binary {
                String::new()
            } else {
                String::from_utf8_lossy(&old_bytes[..old_bytes.len().min(MAX_FILE_BYTES)]).into()
            },
            new_text: if binary {
                String::new()
            } else {
                String::from_utf8_lossy(&new_bytes[..new_bytes.len().min(MAX_FILE_BYTES)]).into()
            },
            binary,
            truncated: baseline_content_missing
                || old_truncated
                || new_truncated
                || old_lines_truncated
                || new_lines_truncated,
        })
    }

    fn resolve_target(
        &self,
        target: &RepositoryTarget,
        database: &WorkspaceDatabase,
    ) -> Result<(PathBuf, Option<Arc<SessionBaseline>>), String> {
        if target.workspace_id.trim().is_empty() {
            return Err("缺少 Git 查询所需的工作区标识。".into());
        }
        if let Some(directory) = &target.directory {
            let path = Path::new(directory);
            if !target.terminal_id.is_empty() || !path.is_absolute() {
                return Err("请选择独立的 Git 仓库目录并提供绝对路径。".into());
            }
            if !path.is_dir() {
                return Err("所选目录不存在或无法访问。".into());
            }
            return Ok((path.to_path_buf(), None));
        }
        if target.terminal_id.is_empty() {
            return Err("缺少 Git 查询所需的终端标识。".into());
        }
        let key = SessionKey {
            terminal_id: target.terminal_id.clone(),
            runtime_revision: target.runtime_revision,
        };
        if let Some(baseline) = self
            .baselines
            .lock()
            .map_err(|_| "Git 会话基线锁已损坏。".to_owned())?
            .get(&key)
            .filter(|item| item.workspace_id == target.workspace_id)
            .cloned()
        {
            return Ok((baseline.root.clone(), Some(baseline)));
        }

        let workspaces = database.list().map_err(|error| error.to_string())?;
        let workspace = workspaces
            .iter()
            .find(|workspace| workspace.id == target.workspace_id)
            .ok_or_else(|| "Git 查询对应的工作区不存在。".to_owned())?;
        let terminal = workspace
            .terminals
            .iter()
            .find(|terminal| terminal.id == target.terminal_id)
            .ok_or_else(|| "Git 查询对应的终端不存在。".to_owned())?;
        Ok((PathBuf::from(&terminal.working_directory), None))
    }
}

fn unavailable_overview(diagnostic: &str) -> RepositoryOverview {
    RepositoryOverview {
        available: false,
        diagnostic: diagnostic.into(),
        root: String::new(),
        branch: String::new(),
        detached: false,
        head: None,
        baseline_head: None,
        baseline_captured: false,
        history_rewritten: false,
        changes: Vec::new(),
        commits: Vec::new(),
        watched: false,
    }
}

fn repository_root(directory: &Path) -> Result<Option<PathBuf>, String> {
    if !directory.is_dir() {
        return Ok(None);
    }
    if let Some(root) = direct_repository_root(directory) {
        return Ok(Some(root));
    }

    let mut candidates = fs::read_dir(directory)
        .map_err(|error| format!("无法扫描终端目录中的 Git 仓库：{error}"))?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_dir() && path.join(".git").exists())
        .collect::<Vec<_>>();
    candidates.sort_by_key(|path| {
        fs::metadata(path)
            .and_then(|metadata| metadata.modified())
            .ok()
    });
    for candidate in candidates.into_iter().rev() {
        if let Some(root) = direct_repository_root(&candidate) {
            return Ok(Some(root));
        }
    }
    Ok(None)
}

fn direct_repository_root(directory: &Path) -> Option<PathBuf> {
    match run_git(directory, &["rev-parse", "--show-toplevel"]) {
        Ok(output) => {
            let value = clean_output(&output);
            (!value.is_empty()).then(|| PathBuf::from(value))
        }
        Err(_) => None,
    }
}

fn current_head(root: &Path) -> Result<Option<String>, String> {
    match run_git(root, &["rev-parse", "--verify", "HEAD"]) {
        Ok(output) => Ok(Some(clean_output(&output))),
        Err(_) => Ok(None),
    }
}

/// HEAD, branch and working tree as one `git status --porcelain=v2 --branch` reports them.
struct StatusSnapshot {
    head: Option<String>,
    branch: String,
    detached: bool,
    changes: Vec<RepositoryChange>,
}

fn collect_status_snapshot(
    root: &Path,
    pre_existing: &HashSet<String>,
) -> Result<StatusSnapshot, String> {
    let output = run_git(
        root,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
        ],
    )?;
    parse_porcelain_v2_status(&output, pre_existing)
}

const INVALID_STATUS_OUTPUT: &str = "Git 状态输出格式无效。";

/// Parses porcelain v2 with `-z`: header lines carry HEAD and the branch, entries carry a fixed
/// number of space-separated fields before a path that may itself contain spaces.
fn parse_porcelain_v2_status(
    output: &[u8],
    pre_existing: &HashSet<String>,
) -> Result<StatusSnapshot, String> {
    let records: Vec<&[u8]> = output.split(|byte| *byte == 0).collect();
    let mut head = None;
    let mut branch_head: Option<String> = None;
    let mut changes = Vec::new();
    let mut index = 0;
    while index < records.len() {
        let record = records[index];
        index += 1;
        if record.is_empty() {
            continue;
        }
        if let Some(value) = record.strip_prefix(b"# branch.oid ") {
            let value = String::from_utf8_lossy(value).into_owned();
            head = (value != "(initial)").then_some(value);
            continue;
        }
        if let Some(value) = record.strip_prefix(b"# branch.head ") {
            branch_head = Some(String::from_utf8_lossy(value).into_owned());
            continue;
        }
        if record.starts_with(b"# ") {
            continue;
        }
        let kind = record[0];
        let (index_status, worktree_status, path, old_path) = match kind {
            b'1' | b'2' | b'u' => {
                if record.len() < 4 {
                    return Err(INVALID_STATUS_OUTPUT.into());
                }
                let fields_before_path = match kind {
                    b'1' => 8,
                    b'2' => 9,
                    _ => 10,
                };
                let path = field_rest(record, fields_before_path)?;
                let old_path = if kind == b'2' {
                    let value = records
                        .get(index)
                        .ok_or_else(|| "Git 重命名状态不完整。".to_owned())?;
                    index += 1;
                    Some(String::from_utf8_lossy(value).into_owned())
                } else {
                    None
                };
                (record[2] as char, record[3] as char, path, old_path)
            }
            b'?' => (
                '?',
                '?',
                String::from_utf8_lossy(record.get(2..).unwrap_or_default()).into_owned(),
                None,
            ),
            b'!' => continue,
            _ => return Err(INVALID_STATUS_OUTPUT.into()),
        };
        let is_pre_existing = pre_existing.contains(&path)
            || old_path
                .as_ref()
                .is_some_and(|old_path| pre_existing.contains(old_path));
        changes.push(RepositoryChange {
            path,
            old_path,
            index_status: normalized_status(index_status),
            worktree_status: normalized_status(worktree_status),
            untracked: index_status == '?' && worktree_status == '?',
            committed: false,
            pre_existing: is_pre_existing,
            worktree_version: None,
        });
    }
    let (branch, detached) = match branch_head.as_deref() {
        Some(name) if name != "(detached)" => (name.to_owned(), false),
        _ => (
            head.as_deref()
                .map(|value| format!("detached@{}", &value[..value.len().min(8)]))
                .unwrap_or_else(|| "未提交分支".into()),
            head.is_some(),
        ),
    };
    Ok(StatusSnapshot {
        head,
        branch,
        detached,
        changes,
    })
}

/// The remainder of a record after `skip` space-separated fields.
fn field_rest(record: &[u8], skip: usize) -> Result<String, String> {
    let mut position = 0;
    for _ in 0..skip {
        match record[position..].iter().position(|byte| *byte == b' ') {
            Some(offset) => position += offset + 1,
            None => return Err(INVALID_STATUS_OUTPUT.into()),
        }
    }
    Ok(String::from_utf8_lossy(&record[position..]).into_owned())
}

fn collect_worktree_changes(
    root: &Path,
    pre_existing: &HashSet<String>,
) -> Result<Vec<RepositoryChange>, String> {
    let output = run_git(
        root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    parse_porcelain_status(&output, pre_existing)
}

fn parse_porcelain_status(
    output: &[u8],
    pre_existing: &HashSet<String>,
) -> Result<Vec<RepositoryChange>, String> {
    let records: Vec<&[u8]> = output.split(|byte| *byte == 0).collect();
    let mut changes = Vec::new();
    let mut index = 0;
    while index < records.len() {
        let record = records[index];
        index += 1;
        if record.is_empty() {
            continue;
        }
        if record.len() < 4 || record[2] != b' ' {
            return Err("Git 状态输出格式无效。".into());
        }
        let index_status = record[0] as char;
        let worktree_status = record[1] as char;
        let path = String::from_utf8_lossy(&record[3..]).into_owned();
        let old_path = if matches!(index_status, 'R' | 'C') {
            let value = records
                .get(index)
                .ok_or_else(|| "Git 重命名状态不完整。".to_owned())?;
            index += 1;
            Some(String::from_utf8_lossy(value).into_owned())
        } else {
            None
        };
        let is_pre_existing = pre_existing.contains(&path)
            || old_path
                .as_ref()
                .is_some_and(|old_path| pre_existing.contains(old_path));
        changes.push(RepositoryChange {
            path,
            old_path,
            index_status: normalized_status(index_status),
            worktree_status: normalized_status(worktree_status),
            untracked: index_status == '?' && worktree_status == '?',
            committed: false,
            pre_existing: is_pre_existing,
            worktree_version: None,
        });
    }
    Ok(changes)
}

fn normalized_status(value: char) -> String {
    // v1 marks "unchanged" with a space, v2 with a dot; neither is a status worth showing.
    if value == ' ' || value == '?' || value == '.' {
        String::new()
    } else {
        value.to_string()
    }
}

fn committed_changes(
    root: &Path,
    base: &str,
    current: &str,
    pre_existing: &HashSet<String>,
) -> Result<Vec<RepositoryChange>, String> {
    if base == current {
        return Ok(Vec::new());
    }
    let output = run_git(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--name-status",
            "-z",
            "--find-renames",
            base,
            current,
        ],
    )?;
    parse_name_status(&output, pre_existing)
}

fn initial_commit_changes(
    root: &Path,
    current: &str,
    pre_existing: &HashSet<String>,
) -> Result<Vec<RepositoryChange>, String> {
    let empty_tree = clean_output(&run_git(root, &["mktree"])?);
    committed_changes(root, &empty_tree, current, pre_existing)
}

fn merge_change_sets(committed: Vec<RepositoryChange>, changes: &mut Vec<RepositoryChange>) {
    for item in committed {
        if let Some(existing) = changes.iter_mut().find(|change| change.path == item.path) {
            existing.committed = true;
            existing.pre_existing |= item.pre_existing;
            if existing.old_path.is_none() {
                existing.old_path = item.old_path;
            }
        } else {
            changes.push(item);
        }
    }
}

fn retain_session_worktree_changes(
    root: &Path,
    baseline: &SessionBaseline,
    changes: &mut Vec<RepositoryChange>,
) {
    changes.retain(|change| {
        if let Some(stamp) = baseline.unsnapshotted_paths.get(&change.path) {
            return *stamp != worktree_stamp(root, &change.path);
        }
        let Some(file) = baseline.dirty_files.get(&change.path) else {
            return true;
        };
        file.change.index_status != change.index_status
            || file.change.worktree_status != change.worktree_status
            || file.change.old_path != change.old_path
            || file.content_fingerprint != worktree_fingerprint(root, &change.path)
    });

    for (path, file) in &baseline.dirty_files {
        if changes.iter().any(|change| change.path == *path) {
            continue;
        }
        let current_fingerprint = worktree_fingerprint(root, path);
        if current_fingerprint != file.content_fingerprint {
            changes.push(RepositoryChange {
                path: path.clone(),
                old_path: file.change.old_path.clone(),
                index_status: String::new(),
                worktree_status: if current_fingerprint.is_some() {
                    "M"
                } else {
                    "D"
                }
                .into(),
                untracked: false,
                committed: false,
                pre_existing: true,
                worktree_version: None,
            });
        }
    }
    for (path, stamp) in &baseline.unsnapshotted_paths {
        if changes.iter().any(|change| change.path == *path) {
            continue;
        }
        let current = worktree_stamp(root, path);
        if current != *stamp {
            changes.push(RepositoryChange {
                path: path.clone(),
                old_path: None,
                index_status: String::new(),
                worktree_status: if current.is_some() { "M" } else { "D" }.into(),
                untracked: false,
                committed: false,
                pre_existing: true,
                worktree_version: None,
            });
        }
    }
}

fn parse_name_status(
    output: &[u8],
    pre_existing: &HashSet<String>,
) -> Result<Vec<RepositoryChange>, String> {
    let fields: Vec<&[u8]> = output
        .split(|byte| *byte == 0)
        .filter(|item| !item.is_empty())
        .collect();
    let mut changes = Vec::new();
    let mut index = 0;
    while index < fields.len() {
        let status = String::from_utf8_lossy(fields[index]).into_owned();
        index += 1;
        let status_code = status.chars().next().unwrap_or('M');
        let first_path = fields
            .get(index)
            .ok_or_else(|| "Git 文件变更输出不完整。".to_owned())?;
        index += 1;
        let (old_path, path) = if matches!(status_code, 'R' | 'C') {
            let new_path = fields
                .get(index)
                .ok_or_else(|| "Git 重命名输出不完整。".to_owned())?;
            index += 1;
            (
                Some(String::from_utf8_lossy(first_path).into_owned()),
                String::from_utf8_lossy(new_path).into_owned(),
            )
        } else {
            (None, String::from_utf8_lossy(first_path).into_owned())
        };
        let is_pre_existing = pre_existing.contains(&path)
            || old_path
                .as_ref()
                .is_some_and(|old_path| pre_existing.contains(old_path));
        changes.push(RepositoryChange {
            path,
            old_path,
            index_status: status_code.to_string(),
            worktree_status: String::new(),
            untracked: false,
            committed: true,
            pre_existing: is_pre_existing,
            worktree_version: None,
        });
    }
    Ok(changes)
}

fn is_ancestor(root: &Path, base: &str, current: &str) -> bool {
    run_git(root, &["merge-base", "--is-ancestor", base, current]).is_ok()
}

fn commits_since(
    root: &Path,
    base: Option<&str>,
    current: Option<&str>,
) -> Result<HashSet<String>, String> {
    let Some(current) = current else {
        return Ok(HashSet::new());
    };
    let Some(base) = base else {
        return Ok(clean_output(&run_git(root, &["rev-list", current])?)
            .lines()
            .map(str::to_owned)
            .collect());
    };
    if base == current {
        return Ok(HashSet::new());
    }
    let range = format!("{base}..{current}");
    Ok(clean_output(&run_git(root, &["rev-list", &range])?)
        .lines()
        .map(str::to_owned)
        .collect())
}

fn collect_commits(
    root: &Path,
    limit: usize,
    session_oids: &HashSet<String>,
    revisions: &[&str],
) -> Result<Vec<RepositoryCommit>, String> {
    collect_commit_page(root, limit, 0, session_oids, revisions)
}

fn collect_commit_page(
    root: &Path,
    limit: usize,
    offset: usize,
    session_oids: &HashSet<String>,
    revisions: &[&str],
) -> Result<Vec<RepositoryCommit>, String> {
    let max_count = format!("--max-count={limit}");
    let skip = format!("--skip={offset}");
    let mut arguments = vec![
        "log",
        "-z",
        "--topo-order",
        "--no-show-signature",
        "--no-notes",
        "--decorate=short",
        &max_count,
        &skip,
        "--pretty=tformat:%H%x00%h%x00%P%x00%D%x00%an%x00%at%x00%s",
    ];
    arguments.extend_from_slice(revisions);
    arguments.push("--");
    let output = run_git(root, &arguments)?;
    let text = String::from_utf8_lossy(&output);
    let fields: Vec<_> = text.split_terminator('\0').collect();
    if fields.len() % 7 != 0 {
        return Err("Git 提交输出格式无效。".into());
    }
    Ok(fields
        .chunks_exact(7)
        .map(|fields| RepositoryCommit {
            oid: fields[0].to_owned(),
            short_oid: fields[1].to_owned(),
            parent_oids: fields[2].split_whitespace().map(str::to_owned).collect(),
            decorations: fields[3]
                .split(',')
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(sanitize_text)
                .collect(),
            author: sanitize_text(fields[4]),
            committed_at: fields[5].parse().unwrap_or_default(),
            summary: sanitize_text(fields[6]),
            in_session: session_oids.contains(fields[0]),
        })
        .collect())
}

fn sanitize_text(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .collect()
}

fn read_git_blob(root: &Path, revision: &str, path: &str) -> Result<(Vec<u8>, bool), String> {
    validate_relative_path(path)?;
    let object = format!("{revision}:{path}");
    let size = match run_git(root, &["cat-file", "-s", &object]) {
        Ok(output) => clean_output(&output).parse::<usize>().unwrap_or_default(),
        Err(_) => return Ok((Vec::new(), false)),
    };
    if size > MAX_FILE_BYTES {
        return Ok((Vec::new(), true));
    }
    match run_git(root, &["cat-file", "blob", &object]) {
        Ok(output) => Ok((output, false)),
        Err(_) => Ok((Vec::new(), false)),
    }
}

fn worktree_fingerprint(root: &Path, path: &str) -> Option<u64> {
    let content = read_worktree_file(root, path).ok()?;
    worktree_fingerprint_from_content(root, path, &content)
}

fn worktree_stamp(root: &Path, path: &str) -> Option<FileStamp> {
    validate_relative_path(path).ok()?;
    let metadata = fs::symlink_metadata(root.join(path)).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return None;
    }
    Some(FileStamp {
        len: metadata.len(),
        modified: metadata.modified().ok(),
    })
}

fn worktree_fingerprint_from_content(root: &Path, path: &str, content: &[u8]) -> Option<u64> {
    validate_relative_path(path).ok()?;
    let file_path = root.join(path);
    let metadata = fs::symlink_metadata(&file_path).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return None;
    }
    let mut hasher = DefaultHasher::new();
    metadata.len().hash(&mut hasher);
    content.hash(&mut hasher);
    Some(hasher.finish())
}

fn truncate_preview_lines(mut content: Vec<u8>) -> (Vec<u8>, bool) {
    let cutoff = content
        .iter()
        .enumerate()
        .filter(|(_, byte)| **byte == b'\n')
        .nth(MAX_PREVIEW_LINES - 1)
        .map(|(index, _)| index + 1);
    if let Some(cutoff) = cutoff.filter(|cutoff| *cutoff < content.len()) {
        content.truncate(cutoff);
        return (content, true);
    }
    (content, false)
}

fn read_worktree_file(root: &Path, path: &str) -> Result<Vec<u8>, String> {
    validate_relative_path(path)?;
    let file_path = root.join(path);
    if !file_path.exists() {
        return Ok(Vec::new());
    }
    let metadata = fs::symlink_metadata(&file_path)
        .map_err(|error| format!("无法读取变更文件元数据：{error}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Ok(Vec::new());
    }
    let canonical_root = root
        .canonicalize()
        .map_err(|error| format!("无法解析 Git 工作树路径：{error}"))?;
    let canonical_file = file_path
        .canonicalize()
        .map_err(|error| format!("无法解析变更文件路径：{error}"))?;
    if !canonical_file.starts_with(canonical_root) {
        return Err("变更文件位于 Git 工作树之外。".into());
    }
    let file = File::open(canonical_file).map_err(|error| format!("无法读取变更文件：{error}"))?;
    read_limited(file.take((MAX_FILE_BYTES + 1) as u64))
}

fn read_limited(mut reader: Take<File>) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    reader
        .read_to_end(&mut output)
        .map_err(|error| format!("无法读取变更文件：{error}"))?;
    Ok(output)
}

fn validate_relative_path(value: &str) -> Result<(), String> {
    let path = Path::new(value);
    if value.trim().is_empty()
        || path.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err("Git 文件路径无效。".into());
    }
    Ok(())
}

fn clean_output(output: &[u8]) -> String {
    String::from_utf8_lossy(output).trim().to_owned()
}

fn run_git(directory: &Path, arguments: &[&str]) -> Result<Vec<u8>, String> {
    let mut command = hidden_command("git");
    command
        .args([
            "-c",
            "core.quotepath=false",
            "-c",
            "color.ui=false",
            "-c",
            "core.fsmonitor=false",
            "--no-pager",
        ])
        .args(arguments)
        .current_dir(directory)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null());
    let output = run_with_timeout(&mut command, GIT_TIMEOUT)
        .map_err(|error| format!("无法运行 Git：{error}"))?;
    if !output.status.success() {
        let diagnostic = clean_output(&output.stderr);
        return Err(if diagnostic.is_empty() {
            "Git 命令执行失败。".into()
        } else {
            diagnostic
        });
    }
    Ok(output.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temporary_repository() -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "termexo-git-session-{}-{unique}",
            std::process::id()
        ))
    }

    #[test]
    fn parses_porcelain_v2_with_branch_header_rename_and_untracked_file() {
        let output = [
            "# branch.oid 62cdf9dd62b128045ec8c692378d7726d2bf8e4c",
            "# branch.head main",
            "# branch.upstream origin/main",
            "# branch.ab +0 -0",
            "1 .M N... 100644 100644 100644 8a1f 8a1f apps/desktop-ui/src/app/app.html",
            "1 M. N... 100644 100644 100644 8a1f 8a1f docs/with space.md",
            "2 R. N... 100644 100644 100644 8a1f 8a1f R100 src/new.rs",
            "src/old.rs",
            "? scratch/notes.txt",
        ]
        .join("\0");
        let snapshot =
            parse_porcelain_v2_status(output.as_bytes(), &HashSet::from(["src/old.rs".into()]))
                .unwrap();

        assert_eq!(
            snapshot.head.as_deref(),
            Some("62cdf9dd62b128045ec8c692378d7726d2bf8e4c")
        );
        assert_eq!(snapshot.branch, "main");
        assert!(!snapshot.detached);
        assert_eq!(snapshot.changes.len(), 4);
        let by_path = |path: &str| snapshot.changes.iter().find(|c| c.path == path).unwrap();
        assert_eq!(
            by_path("apps/desktop-ui/src/app/app.html").worktree_status,
            "M"
        );
        assert_eq!(by_path("apps/desktop-ui/src/app/app.html").index_status, "");
        assert_eq!(by_path("docs/with space.md").index_status, "M");
        let renamed = by_path("src/new.rs");
        assert_eq!(renamed.old_path.as_deref(), Some("src/old.rs"));
        assert!(renamed.pre_existing);
        assert!(by_path("scratch/notes.txt").untracked);
    }

    #[test]
    fn parses_porcelain_v2_detached_and_initial_heads() {
        let detached = parse_porcelain_v2_status(
            "# branch.oid 62cdf9dd62b128045ec8c692378d7726d2bf8e4c\0# branch.head (detached)\0"
                .as_bytes(),
            &HashSet::new(),
        )
        .unwrap();
        assert!(detached.detached);
        assert_eq!(detached.branch, "detached@62cdf9dd");

        let initial = parse_porcelain_v2_status(
            "# branch.oid (initial)\0# branch.head main\0".as_bytes(),
            &HashSet::new(),
        )
        .unwrap();
        assert!(initial.head.is_none());
        assert_eq!(initial.branch, "main");
        assert!(!initial.detached);
    }

    #[test]
    fn parses_status_with_rename_and_untracked_file() {
        let output = b" M src/main.rs\0R  src/new.rs\0src/old.rs\0?? notes a.txt\0";
        let changes =
            parse_porcelain_status(output, &HashSet::from(["src/main.rs".into()])).unwrap();

        assert_eq!(changes.len(), 3);
        assert_eq!(changes[0].path, "src/main.rs");
        assert!(changes[0].pre_existing);
        assert_eq!(changes[1].old_path.as_deref(), Some("src/old.rs"));
        assert_eq!(changes[1].path, "src/new.rs");
        assert!(changes[2].untracked);
    }

    #[test]
    fn parses_committed_name_status() {
        let output = b"M\0src/main.rs\0R100\0old name.rs\0new name.rs\0";
        let changes = parse_name_status(output, &HashSet::new()).unwrap();

        assert_eq!(changes.len(), 2);
        assert!(changes[0].committed);
        assert_eq!(changes[1].old_path.as_deref(), Some("old name.rs"));
        assert_eq!(changes[1].path, "new name.rs");
    }

    #[cfg(windows)]
    #[test]
    fn rejects_paths_outside_the_worktree() {
        assert!(validate_relative_path("src/main.rs").is_ok());
        assert!(validate_relative_path("../secret.txt").is_err());
        assert!(validate_relative_path("C:\\secret.txt").is_err());
    }

    #[test]
    fn excludes_unchanged_preexisting_edits_from_session_changes() {
        let root = temporary_repository();
        fs::create_dir_all(&root).unwrap();
        if run_git(&root, &["init"]).is_err() {
            fs::remove_dir_all(&root).ok();
            return;
        }
        run_git(&root, &["config", "user.name", "Termexo Test"]).unwrap();
        run_git(&root, &["config", "user.email", "termexo@example.invalid"]).unwrap();
        fs::write(root.join("sample.txt"), "committed\n").unwrap();
        run_git(&root, &["add", "sample.txt"]).unwrap();
        run_git(&root, &["commit", "-m", "initial"]).unwrap();

        fs::write(root.join("sample.txt"), "before session\n").unwrap();
        let change = collect_worktree_changes(&root, &HashSet::new())
            .unwrap()
            .into_iter()
            .next()
            .unwrap();
        let baseline = SessionBaseline {
            workspace_id: "workspace".into(),
            root: root.clone(),
            head: current_head(&root).unwrap(),
            repository_missing_at_start: false,
            snapshot_truncated: false,
            unsnapshotted_paths: HashMap::new(),
            dirty_files: HashMap::from([(
                change.path.clone(),
                BaselineFile {
                    content: read_worktree_file(&root, &change.path).unwrap(),
                    content_fingerprint: worktree_fingerprint(&root, &change.path),
                    change,
                },
            )]),
        };
        let pre_existing = HashSet::from(["sample.txt".into()]);
        let mut unchanged = collect_worktree_changes(&root, &pre_existing).unwrap();
        retain_session_worktree_changes(&root, &baseline, &mut unchanged);
        assert!(unchanged.is_empty());

        fs::write(root.join("sample.txt"), "changed in session\n").unwrap();
        let mut changed = collect_worktree_changes(&root, &pre_existing).unwrap();
        retain_session_worktree_changes(&root, &baseline, &mut changed);
        assert_eq!(changed.len(), 1);
        assert!(changed[0].pre_existing);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn oversized_preexisting_file_does_not_hide_other_session_changes() {
        let root = temporary_repository();
        fs::create_dir_all(&root).unwrap();
        if run_git(&root, &["init"]).is_err() {
            fs::remove_dir_all(&root).ok();
            return;
        }
        fs::write(root.join("large.bin"), vec![0; MAX_FILE_BYTES + 1]).unwrap();
        fs::write(root.join("small.txt"), "before session\n").unwrap();

        let manager = RepositoryManager::default();
        manager
            .capture_baseline(Some("workspace"), "terminal", 0, &root.to_string_lossy())
            .unwrap();
        let baseline = manager
            .baselines
            .lock()
            .unwrap()
            .values()
            .next()
            .cloned()
            .unwrap();
        assert!(baseline.snapshot_truncated);
        assert!(baseline.unsnapshotted_paths.contains_key("large.bin"));
        assert!(baseline.dirty_files.contains_key("small.txt"));

        fs::write(root.join("small.txt"), "changed in session\n").unwrap();
        let pre_existing = HashSet::from(["large.bin".into(), "small.txt".into()]);
        let mut changes = collect_worktree_changes(&root, &pre_existing).unwrap();
        retain_session_worktree_changes(&root, &baseline, &mut changes);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].path, "small.txt");

        fs::write(root.join("large.bin"), vec![1; MAX_FILE_BYTES + 2]).unwrap();
        let mut changes = collect_worktree_changes(&root, &pre_existing).unwrap();
        retain_session_worktree_changes(&root, &baseline, &mut changes);
        assert_eq!(changes.len(), 2);
        assert!(changes.iter().any(|change| change.path == "large.bin"));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn explicit_git_folders_use_their_own_head_without_a_terminal_baseline() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("other project");
        let subdir = root.join("src");
        fs::create_dir_all(&subdir).unwrap();
        run_git(&root, &["init", "-b", "main"]).unwrap();
        run_git(&root, &["config", "user.name", "Termexo Test"]).unwrap();
        run_git(&root, &["config", "user.email", "test@example.org"]).unwrap();
        fs::write(root.join("file.txt"), "first\n").unwrap();
        run_git(&root, &["add", "file.txt"]).unwrap();
        run_git(&root, &["commit", "-m", "first"]).unwrap();
        run_git(&root, &["branch", "previous"]).unwrap();
        fs::write(root.join("file.txt"), "second\n").unwrap();
        run_git(&root, &["commit", "-am", "second"]).unwrap();
        fs::write(root.join("file.txt"), "uncommitted\n").unwrap();

        let manager = RepositoryManager::default();
        let db = WorkspaceDatabase::open(temp.path().join("workspaces.db")).unwrap();
        manager
            .capture_baseline(Some("w"), "terminal", 0, &root.to_string_lossy())
            .unwrap();
        let folder = RepositoryTarget {
            workspace_id: "w".into(),
            terminal_id: String::new(),
            runtime_revision: 0,
            directory: Some(subdir.to_string_lossy().into_owned()),
        };
        let session = RepositoryTarget {
            terminal_id: "terminal".into(),
            directory: None,
            ..folder.clone()
        };
        let original = manager.overview(&session, &db, None).unwrap();
        assert!(original.baseline_captured && original.changes.is_empty());
        let result = manager.overview(&folder, &db, None).unwrap();
        assert_eq!(
            Path::new(&result.root).canonicalize().unwrap(),
            root.canonicalize().unwrap()
        );
        assert!(!result.baseline_captured && !result.watched);
        assert_eq!(result.changes.len(), 1);
        assert_eq!(result.changes[0].path, "file.txt");
        let diff = manager.diff(&folder, &db, "file.txt").unwrap();
        assert_eq!(diff.old_text.trim(), "second");
        assert_eq!(diff.new_text.trim(), "uncommitted");
        let history = manager.history(&folder, &db, None, None, None).unwrap();
        assert_eq!(history.commits.len(), 2);
        assert!(history.commits.iter().all(|commit| !commit.in_session));
        let oid = &history.commits[0].oid;
        let detail = manager.commit_details(&folder, &db, oid).unwrap();
        assert_eq!(detail.summary, "second");
        let comparison = manager
            .compare_branches(&folder, &db, "refs/heads/previous", "refs/heads/main")
            .unwrap();
        assert_eq!(comparison.head_only, 1);
        let revision = manager
            .revision_diff(&folder, &db, &comparison.range, "file.txt", None)
            .unwrap();
        assert_eq!(revision.old_text.trim(), "first");
        assert_eq!(revision.new_text.trim(), "second");
        assert!(manager
            .overview(&session, &db, None)
            .unwrap()
            .changes
            .is_empty());

        let mut before = result;
        before.mark_selected_file(Some("file.txt"));
        fs::write(root.join("file.txt"), "uncommitted and edited again\n").unwrap();
        let mut after = manager.overview(&folder, &db, None).unwrap();
        after.mark_selected_file(Some("not-listed.txt"));
        assert!(after.changes[0].worktree_version.is_none());
        after.mark_selected_file(Some("file.txt"));
        assert_eq!(
            before.changes[0].worktree_status,
            after.changes[0].worktree_status
        );
        assert_ne!(
            before.changes[0].worktree_version,
            after.changes[0].worktree_version
        );

        let mut invalid = folder;
        invalid.directory = Some(temp.path().to_string_lossy().into_owned());
        assert!(!manager.overview(&invalid, &db, None).unwrap().available);
        invalid.directory = Some("relative".into());
        assert!(manager.overview(&invalid, &db, None).is_err());
        invalid.directory = Some(root.to_string_lossy().into_owned());
        invalid.terminal_id = "terminal".into();
        assert!(manager.overview(&invalid, &db, None).is_err());
    }

    #[test]
    fn discovers_a_repository_created_below_the_terminal_directory() {
        let terminal_directory = temporary_repository();
        let project = terminal_directory.join("new-project");
        fs::create_dir_all(&project).unwrap();
        if run_git(&project, &["init"]).is_err() {
            fs::remove_dir_all(&terminal_directory).ok();
            return;
        }

        // Normalize both paths: macOS temp directories may be symlinks, while Windows
        // canonicalization adds a verbatim prefix that Git's output does not include.
        let project = project.canonicalize().unwrap();
        let discovered = repository_root(&terminal_directory)
            .unwrap()
            .map(|path| path.canonicalize().unwrap());
        assert_eq!(discovered, Some(project));
        fs::remove_dir_all(&terminal_directory).ok();
    }

    #[test]
    fn preserves_the_original_baseline_across_runtime_restarts() {
        let root = temporary_repository();
        fs::create_dir_all(&root).unwrap();
        if run_git(&root, &["init"]).is_err() {
            fs::remove_dir_all(&root).ok();
            return;
        }
        run_git(&root, &["config", "user.name", "Termexo Test"]).unwrap();
        run_git(&root, &["config", "user.email", "termexo@example.invalid"]).unwrap();
        fs::write(root.join("sample.txt"), "initial\n").unwrap();
        run_git(&root, &["add", "sample.txt"]).unwrap();
        run_git(&root, &["commit", "-m", "initial"]).unwrap();

        let manager = RepositoryManager::default();
        manager
            .capture_baseline(Some("workspace"), "terminal", 0, &root.to_string_lossy())
            .unwrap();
        let initial_head = current_head(&root).unwrap();
        fs::write(root.join("sample.txt"), "second\n").unwrap();
        run_git(&root, &["add", "sample.txt"]).unwrap();
        run_git(&root, &["commit", "-m", "second"]).unwrap();
        manager
            .capture_baseline(Some("workspace"), "terminal", 1, &root.to_string_lossy())
            .unwrap();

        let baselines = manager.baselines.lock().unwrap();
        assert_eq!(baselines.len(), 1);
        assert_eq!(baselines.values().next().unwrap().head, initial_head);
        drop(baselines);
        manager.remove_terminal("terminal");
        assert!(manager.baselines.lock().unwrap().is_empty());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn restored_terminal_does_not_capture_existing_changes_as_new_baseline() {
        let root = temporary_repository();
        fs::create_dir_all(&root).unwrap();
        if run_git(&root, &["init"]).is_err() {
            fs::remove_dir_all(&root).ok();
            return;
        }
        fs::write(root.join("existing.txt"), "changed before restart\n").unwrap();

        // A new RepositoryManager represents a new app process, while revision 1 identifies
        // the terminal session restored from the persisted workspace.
        let manager = RepositoryManager::default();
        manager
            .capture_baseline(Some("workspace"), "terminal", 1, &root.to_string_lossy())
            .unwrap();
        assert!(manager.baselines.lock().unwrap().is_empty());
        let changes = collect_worktree_changes(&root, &HashSet::new()).unwrap();
        assert!(changes.iter().any(|change| change.path == "existing.txt"));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn reads_local_and_remote_branch_history_without_switching_head() {
        let root = temporary_repository();
        fs::create_dir_all(&root).unwrap();
        if run_git(&root, &["init", "-b", "main"]).is_err() {
            fs::remove_dir_all(&root).ok();
            return;
        }
        run_git(&root, &["config", "user.name", "Termexo Test"]).unwrap();
        run_git(&root, &["config", "user.email", "termexo@example.invalid"]).unwrap();
        let commit = |summary| {
            run_git(
                &root,
                &[
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "--allow-empty",
                    "-m",
                    summary,
                ],
            )
            .unwrap();
        };
        commit("common");
        run_git(&root, &["checkout", "-b", "feature"]).unwrap();
        commit("feature commit");
        run_git(
            &root,
            &["update-ref", "refs/remotes/origin/feature", "HEAD"],
        )
        .unwrap();
        run_git(
            &root,
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/feature",
            ],
        )
        .unwrap();
        run_git(&root, &["checkout", "main"]).unwrap();
        commit("main commit");
        let head = current_head(&root).unwrap();
        let session_oids = HashSet::from([head.clone().unwrap()]);

        let all = collect_history(&root, head.as_deref(), None, None, 50, &session_oids).unwrap();
        assert_eq!(all.commits.len(), 3);
        assert_eq!(
            all.branches
                .iter()
                .map(|branch| branch.name.as_str())
                .collect::<Vec<_>>(),
            ["feature", "main", "origin/feature"]
        );
        assert!(all
            .commits
            .iter()
            .any(|commit| commit.in_session && commit.summary == "main commit"));
        for reference in ["refs/heads/feature", "refs/remotes/origin/feature"] {
            let history = collect_history(
                &root,
                head.as_deref(),
                Some(reference),
                None,
                50,
                &session_oids,
            )
            .unwrap();
            assert_eq!(
                history
                    .commits
                    .iter()
                    .map(|commit| commit.summary.as_str())
                    .collect::<Vec<_>>(),
                ["feature commit", "common"]
            );
        }
        assert!(collect_history(
            &root,
            head.as_deref(),
            Some("--help"),
            None,
            50,
            &session_oids
        )
        .is_err());
        let summaries = |history: &RepositoryHistory| {
            history
                .commits
                .iter()
                .map(|commit| commit.summary.clone())
                .collect::<Vec<_>>()
        };
        let first_page =
            collect_history(&root, head.as_deref(), None, None, 1, &session_oids).unwrap();
        let second_page = collect_history(
            &root,
            head.as_deref(),
            None,
            first_page.next.as_ref(),
            1,
            &session_oids,
        )
        .unwrap();
        let third_page = collect_history(
            &root,
            head.as_deref(),
            None,
            second_page.next.as_ref(),
            1,
            &session_oids,
        )
        .unwrap();
        assert_eq!(
            [
                summaries(&first_page),
                summaries(&second_page),
                summaries(&third_page)
            ]
            .concat(),
            summaries(&all)
        );
        assert!(third_page.next.is_none());
        assert_eq!(current_head(&root).unwrap(), head);
        commit("history moved");
        let moved = current_head(&root).unwrap();
        assert!(collect_history(
            &root,
            moved.as_deref(),
            None,
            first_page.next.as_ref(),
            1,
            &session_oids
        )
        .is_err());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn limits_diff_previews_by_line_count() {
        let content = "line\n".repeat(MAX_PREVIEW_LINES + 1).into_bytes();
        let (content, truncated) = truncate_preview_lines(content);

        assert!(truncated);
        assert_eq!(
            content.iter().filter(|byte| **byte == b'\n').count(),
            MAX_PREVIEW_LINES
        );
    }
}
