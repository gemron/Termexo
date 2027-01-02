use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

use crate::agent::AgentSession;
use crate::config::{AccountProfile, McpProfile, ModelProfile, NetworkProfile};
use crate::hooks::AgentEvent;

#[cfg(feature = "desktop")]
pub mod project_documents;
pub mod todo;

const INITIAL_MIGRATION: &str = include_str!("../../migrations/0001_initial.sql");
const AGENT_MIGRATION: &str = include_str!("../../migrations/0002_agent_sessions.sql");
const NETWORK_MIGRATION: &str = include_str!("../../migrations/0003_network_profiles.sql");
const ACCOUNT_MIGRATION: &str = include_str!("../../migrations/0004_account_profiles.sql");
const ACCOUNT_LOGIN_MIGRATION: &str =
    include_str!("../../migrations/0013_account_login_methods.sql");
const API_PROTOCOL_MIGRATION: &str = include_str!("../../migrations/0005_api_protocol.sql");
const PROVIDER_PROFILE_MIGRATION: &str =
    include_str!("../../migrations/0006_provider_profiles.sql");
const PROVIDER_PLAN_MIGRATION: &str = include_str!("../../migrations/0007_provider_plans.sql");
const REASONING_EFFORT_MIGRATION: &str = include_str!("../../migrations/0010_reasoning_effort.sql");
const V05_ASSETS_MIGRATION: &str = include_str!("../../migrations/0008_v05_assets.sql");
const APP_SETTINGS_MIGRATION: &str = include_str!("../../migrations/0009_app_settings.sql");
const TODO_SNAPSHOTS_MIGRATION: &str = include_str!("../../migrations/0012_todo_snapshots.sql");
const AGENT_EVENT_INDEX_MIGRATION: &str =
    include_str!("../../migrations/0011_agent_events_created_index.sql");

/// How long an agent event is kept. Nothing reads further back: the inspector shows the latest
/// batch and a task only matches a session through its recent events.
const AGENT_EVENT_RETENTION_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// How many events survive, whatever their age.
///
/// Age alone does not bound a table whose rows have no size limit: one database reached 22 000
/// events and 208 MB well inside the 30-day window. The inspector lists the newest 250.
const MAX_RETAINED_AGENT_EVENTS: i64 = 5_000;

/// Largest event detail stored whole.
///
/// A tool's result arrives here in full — the file it read, every line a search matched, up to
/// 2 MB in one row — while the only thing read back out of it is a handful of short fields. The
/// poll re-reads the newest 250 events every second, so whatever is kept here is parsed,
/// re-serialised and sent across the IPC boundary once a second, for as long as the app is open.
const MAX_EVENT_DETAIL_BYTES: usize = 4 * 1024;

/// Longest single string kept inside a detail that had to be cut down.
const MAX_EVENT_DETAIL_FIELD_CHARS: usize = 500;

/// The detail fields the UI actually reads — see `eventDetail` in the inspector panel.
const RETAINED_EVENT_DETAIL_FIELDS: [&str; 6] = [
    "tool_name",
    "notification_type",
    "error_details",
    "error",
    "message",
    "source",
];

/// Marks a detail that was cut down, so a reader can tell it is not the whole payload.
const TRUNCATED_DETAIL_FIELD: &str = "termexoTruncated";
const LEGACY_MINIMAX_M3_MODEL: &str = "MiniMax-M3[1m]";
const MINIMAX_M3_MODEL: &str = "MiniMax-M3";

fn default_grid_dimension() -> u8 {
    2
}

fn default_workspace_theme_color() -> String {
    "#58c7a0".to_string()
}

#[derive(Debug, Error)]
pub enum DatabaseError {
    #[error("database access failed: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("workspace snapshot is invalid: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("workspace database lock is poisoned")]
    LockPoisoned,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    #[serde(default = "default_workspace_theme_color")]
    pub theme_color: String,
    #[serde(default)]
    pub sort_order: u32,
    pub project_path: String,
    pub project_type: String,
    pub active_branch: String,
    pub favorite: bool,
    pub last_opened_at: i64,
    pub layout: String,
    #[serde(default = "default_grid_dimension")]
    pub grid_columns: u8,
    #[serde(default = "default_grid_dimension")]
    pub grid_rows: u8,
    pub terminals: Vec<TerminalSession>,
    #[serde(default)]
    pub common_actions: Vec<CommonAction>,
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub session_approvals: std::collections::HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSession {
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub environment: std::collections::HashMap<String, String>,
    #[serde(default)]
    pub common_action_id: Option<String>,
    #[serde(default)]
    pub tab_pinned: bool,
    pub id: String,
    pub name: String,
    pub working_directory: String,
    pub shell: String,
    pub agent_type: String,
    pub status: String,
    // Keep the launch that owns this status in both saved layouts and workspace-changed events.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_revision: Option<u64>,
    pub model: String,
    pub branch: String,
    pub command: Option<String>,
    #[serde(default)]
    pub account_login: bool,
    pub native_session_id: Option<String>,
    pub profile_id: Option<String>,
    pub mcp_profile_id: Option<String>,
    pub account_profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval_level: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auto_confirm: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude_permission_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context1m: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mcp_profile_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommonAction {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub environment: std::collections::HashMap<String, String>,
    pub id: String,
    pub name: String,
    pub command: String,
    pub working_directory: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub terminal_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PromptAsset {
    pub id: String,
    pub workspace_id: String,
    pub terminal_id: Option<String>,
    pub terminal_name: String,
    pub agent_type: String,
    pub kind: String,
    pub content: String,
    #[serde(default)]
    pub redacted: bool,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

impl PromptAsset {
    pub fn validate(&self) -> Result<(), String> {
        if self.id.trim().is_empty() || self.workspace_id.trim().is_empty() {
            return Err("Prompt asset is missing an ID or workspace.".into());
        }
        if !matches!(self.kind.as_str(), "draft" | "history") {
            return Err("Prompt asset kind is invalid.".into());
        }
        if self.content.len() > 256 * 1024 {
            return Err("Prompt asset exceeds the 256 KiB safety limit.".into());
        }
        if self.kind == "draft" && self.terminal_id.as_deref().unwrap_or("").is_empty() {
            return Err("A draft must be associated with a terminal.".into());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HandoffRecord {
    pub id: String,
    pub workspace_id: String,
    pub source_terminal_id: Option<String>,
    pub title: String,
    pub package_json: String,
    pub created_at: i64,
    pub updated_at: i64,
}

impl HandoffRecord {
    pub fn validate(&self) -> Result<(), String> {
        if self.id.trim().is_empty() || self.workspace_id.trim().is_empty() {
            return Err("Handoff package is missing an ID or workspace.".into());
        }
        if self.title.trim().is_empty() {
            return Err("Handoff package title cannot be empty.".into());
        }
        if self.package_json.len() > 2 * 1024 * 1024 {
            return Err("Handoff package exceeds the 2 MB safety limit.".into());
        }
        let parsed: serde_json::Value = serde_json::from_str(&self.package_json)
            .map_err(|error| format!("Handoff package JSON is invalid: {error}"))?;
        if !parsed.is_object() {
            return Err("Handoff package must be a JSON object.".into());
        }
        Ok(())
    }
}

pub struct WorkspaceDatabase {
    connection: Mutex<Connection>,
}

/// Takes the database lock, recovering it when a previous holder panicked.
///
/// A poisoned mutex stays poisoned for the life of the process, so refusing it would turn one
/// panic into a database nothing can reach again — the same failure that left a terminal stranded
/// before its own lock was made recoverable.
fn lock_recovering_database(lock: &Mutex<Connection>) -> std::sync::MutexGuard<'_, Connection> {
    match lock.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            tracing::warn!("database lock had been poisoned by an earlier panic; recovered");
            poisoned.into_inner()
        }
    }
}

impl WorkspaceDatabase {
    pub fn open(path: PathBuf) -> Result<Self, DatabaseError> {
        let connection = Connection::open(path)?;
        connection.execute_batch(INITIAL_MIGRATION)?;
        connection.execute_batch(AGENT_MIGRATION)?;
        migrate_codex_subagent_metadata(&connection)?;
        connection.execute_batch(NETWORK_MIGRATION)?;
        connection.execute_batch(ACCOUNT_MIGRATION)?;
        run_account_login_migration(&connection)?;
        run_multi_agent_accounts_migration(&connection)?;
        run_api_protocol_migration(&connection)?;
        run_provider_profile_migration(&connection)?;
        connection.execute_batch(V05_ASSETS_MIGRATION)?;
        connection.execute_batch(APP_SETTINGS_MIGRATION)?;
        split_legacy_single_protocol_profiles(&connection)?;
        migrate_legacy_minimax_m3_model(&connection)?;
        migrate_codex_default_model_profile(&connection)?;
        ensure_default_profile(&connection)?;
        connection.execute_batch(AGENT_EVENT_INDEX_MIGRATION)?;
        connection.execute_batch(TODO_SNAPSHOTS_MIGRATION)?;
        todo::migrate(&connection)?;
        connection.execute_batch(include_str!("../../migrations/0014_project_documents.sql"))?;
        prune_stale_agent_events(&connection)?;
        // Pruning frees rows but leaves the pages behind, and compacting rewrites the ones that
        // stayed. Reclaiming the file is worth its one-off cost only when either found something,
        // which on an already-compacted database is never.
        if compact_stored_agent_events(&connection)? > 0 {
            connection.execute_batch("VACUUM")?;
        }
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    /// Writes a consistent copy of the database to another path, compacting it on the way.
    ///
    /// A file copy of an open database promises nothing: the write-ahead log holds pages the file
    /// does not, so the copy can be torn. `VACUUM INTO` takes its own consistent read and writes a
    /// database with no log to replay, which is what makes it safe to do while the app is running.
    pub fn copy_to(&self, target: &Path) -> Result<(), DatabaseError> {
        let connection = lock_recovering_database(&self.connection);
        connection.execute("VACUUM INTO ?1", params![target.to_string_lossy().as_ref()])?;
        Ok(())
    }

    /// Reads one application-wide setting document, or `None` when it was never written.
    pub fn read_app_setting(&self, key: &str) -> Result<Option<String>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare("SELECT value FROM app_settings WHERE key = ?1")?;
        let mut rows = statement.query_map(params![key], |row| row.get::<_, String>(0))?;
        rows.next().transpose().map_err(DatabaseError::from)
    }

    pub fn write_app_setting(&self, key: &str, value: &str) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        connection.execute(
            "INSERT INTO app_settings (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
                 value = excluded.value,
                 updated_at = excluded.updated_at",
            params![key, value, unix_timestamp_millis()],
        )?;
        Ok(())
    }

    /// Atomic across processes: an external notification occurrence can be claimed only once.
    pub fn claim_app_setting(&self, key: &str, value: &str) -> Result<bool, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let inserted = connection.execute(
            "INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
            params![key, value, unix_timestamp_millis()],
        )?;
        Ok(inserted == 1)
    }

    pub fn list_todo_snapshots(&self) -> Result<Vec<Value>, DatabaseError> {
        self.read_todo_snapshots(false)
    }

    /// Clients that understand unavailable boards can still display the other
    /// workspaces. Never pass a broken document off as an empty editable board.
    /// Legacy clients and the email worker retain all-or-error reads.
    pub fn read_todo_snapshots(&self, allow_partial: bool) -> Result<Vec<Value>, DatabaseError> {
        self.todo_boards(allow_partial, false)
    }

    pub fn todo_boards(
        &self,
        allow_partial: bool,
        with_revision: bool,
    ) -> Result<Vec<Value>, DatabaseError> {
        let connection = lock_recovering_database(&self.connection);
        let mut statement = connection.prepare(
            "SELECT workspace_id, snapshot_json, revision FROM todo_snapshots ORDER BY workspace_id",
        )?;
        let documents = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        documents
            .into_iter()
            .map(|(id, document, revision)| {
                let parsed = serde_json::from_str::<Value>(&document).map(|mut board| {
                    if with_revision && board.is_object() {
                        board["revision"] = Value::from(revision);
                    }
                    board
                });
                if !allow_partial {
                    return parsed.map_err(DatabaseError::from);
                }
                match parsed {
                    Ok(board) if board["workspaceId"].as_str() == Some(id.as_str()) => Ok(board),
                    _ => Ok(serde_json::json!({ "workspaceId": id, "unavailable": true })),
                }
            })
            .collect()
    }

    #[cfg(test)]
    pub fn save_todo_snapshot(
        &self,
        workspace_id: &str,
        snapshot: &Value,
    ) -> Result<(), DatabaseError> {
        self.save_boards(&[(workspace_id, snapshot, None)])?;
        Ok(())
    }

    pub fn delete_todo_snapshot(&self, workspace_id: &str) -> Result<(), DatabaseError> {
        let connection = lock_recovering_database(&self.connection);
        connection.execute(
            "DELETE FROM todo_snapshots WHERE workspace_id = ?1",
            [workspace_id],
        )?;
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<Workspace>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT layout_json
             FROM workspaces
             ORDER BY created_at ASC",
        )?;
        let snapshots = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;

        let mut workspaces = snapshots
            .into_iter()
            .map(|snapshot| serde_json::from_str(&snapshot).map_err(DatabaseError::from))
            .collect::<Result<Vec<Workspace>, DatabaseError>>()?;
        workspaces.sort_by_key(|workspace| workspace.sort_order);
        Ok(workspaces)
    }

    #[cfg(test)]
    pub fn save(&self, workspace: &Workspace) -> Result<(), DatabaseError> {
        self.save_reconciled(workspace.clone(), &HashMap::new())
            .map(drop)
    }

    /// Persist and broadcast the same launch. An older client can still rename, pin,
    /// reorder or close a tab without reverting its process to an earlier launch.
    pub fn save_reconciled(
        &self,
        mut workspace: Workspace,
        live: &HashMap<String, u64>,
    ) -> Result<Workspace, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        // A confirmed PTY revision is authoritative even if a client prepared a higher
        // revision before finding that another client had already started the process.
        let confirmed = |t: &TerminalSession| {
            t.runtime_revision.is_some() && t.runtime_revision == live.get(&t.id).copied()
        };
        if workspace.terminals.iter().any(|t| !confirmed(t)) {
            let previous: Option<String> = connection
                .query_row(
                    "SELECT layout_json FROM workspaces WHERE id = ?1",
                    [&workspace.id],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(previous) = previous {
                let saved: Workspace = serde_json::from_str(&previous)?;
                let mut terminals: HashMap<_, _> = saved
                    .terminals
                    .into_iter()
                    .map(|t| (t.id.clone(), t))
                    .collect();
                for incoming in &mut workspace.terminals {
                    let Some(mut current) = terminals.remove(&incoming.id) else {
                        continue;
                    };
                    if current.runtime_revision <= incoming.runtime_revision || confirmed(incoming)
                    {
                        continue;
                    }
                    current.name = std::mem::take(&mut incoming.name);
                    current.tab_pinned = incoming.tab_pinned;
                    *incoming = current;
                }
            }
        }
        let snapshot = serde_json::to_string(&workspace)?;
        let now = unix_timestamp_millis();

        connection.execute(
            "INSERT INTO workspaces (
                 id, name, project_path, project_type, active_branch,
                 layout_json, created_at, updated_at, last_opened_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name,
                 project_path = excluded.project_path,
                 project_type = excluded.project_type,
                 active_branch = excluded.active_branch,
                 layout_json = excluded.layout_json,
                 updated_at = excluded.updated_at,
                 last_opened_at = excluded.last_opened_at",
            params![
                workspace.id,
                workspace.name,
                workspace.project_path,
                workspace.project_type,
                workspace.active_branch,
                snapshot,
                now,
                workspace.last_opened_at,
            ],
        )?;
        Ok(workspace)
    }

    pub fn delete_workspace(&self, workspace_id: &str) -> Result<(), DatabaseError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let transaction = connection.transaction()?;
        transaction.execute(
            "DELETE FROM prompt_assets WHERE workspace_id = ?1",
            [workspace_id],
        )?;
        transaction.execute(
            "DELETE FROM handoff_packages WHERE workspace_id = ?1",
            [workspace_id],
        )?;
        transaction.execute("DELETE FROM workspaces WHERE id = ?1", [workspace_id])?;
        transaction.execute(
            "DELETE FROM project_documents WHERE workspace_id = ?1",
            [workspace_id],
        )?;
        transaction.execute(
            "DELETE FROM todo_deliveries WHERE workspace_id = ?1",
            [workspace_id],
        )?;
        transaction.execute(
            "DELETE FROM todo_snapshots WHERE workspace_id = ?1",
            [workspace_id],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn list_prompt_assets(
        &self,
        workspace_id: Option<&str>,
    ) -> Result<Vec<PromptAsset>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT id, workspace_id, terminal_id, terminal_name, agent_type, kind, content,
                    redacted, favorite, pinned, created_at, updated_at
             FROM prompt_assets
             WHERE (?1 IS NULL OR workspace_id = ?1)
             ORDER BY pinned DESC, favorite DESC, updated_at DESC
             LIMIT 1000",
        )?;
        let rows = statement.query_map([workspace_id], |row| {
            Ok(PromptAsset {
                id: row.get(0)?,
                workspace_id: row.get(1)?,
                terminal_id: row.get(2)?,
                terminal_name: row.get(3)?,
                agent_type: row.get(4)?,
                kind: row.get(5)?,
                content: row.get(6)?,
                redacted: row.get(7)?,
                favorite: row.get(8)?,
                pinned: row.get(9)?,
                created_at: row.get(10)?,
                updated_at: row.get(11)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(DatabaseError::from)
    }

    pub fn save_prompt_asset(&self, asset: &PromptAsset) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        connection.execute(
            "INSERT INTO prompt_assets (
                 id, workspace_id, terminal_id, terminal_name, agent_type, kind, content,
                 redacted, favorite, pinned, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
                 workspace_id = excluded.workspace_id,
                 terminal_id = excluded.terminal_id,
                 terminal_name = excluded.terminal_name,
                 agent_type = excluded.agent_type,
                 kind = excluded.kind,
                 content = excluded.content,
                 redacted = excluded.redacted,
                 favorite = excluded.favorite,
                 pinned = excluded.pinned,
                 updated_at = excluded.updated_at",
            params![
                asset.id,
                asset.workspace_id,
                asset.terminal_id,
                asset.terminal_name,
                asset.agent_type,
                asset.kind,
                asset.content,
                asset.redacted,
                asset.favorite,
                asset.pinned,
                asset.created_at,
                asset.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_prompt_asset(&self, asset_id: &str) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        connection.execute("DELETE FROM prompt_assets WHERE id = ?1", [asset_id])?;
        Ok(())
    }

    pub fn list_handoff_packages(
        &self,
        workspace_id: Option<&str>,
    ) -> Result<Vec<HandoffRecord>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT id, workspace_id, source_terminal_id, title, package_json, created_at, updated_at
             FROM handoff_packages
             WHERE (?1 IS NULL OR workspace_id = ?1)
             ORDER BY updated_at DESC
             LIMIT 250",
        )?;
        let rows = statement.query_map([workspace_id], |row| {
            Ok(HandoffRecord {
                id: row.get(0)?,
                workspace_id: row.get(1)?,
                source_terminal_id: row.get(2)?,
                title: row.get(3)?,
                package_json: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(DatabaseError::from)
    }

    pub fn save_handoff_package(&self, record: &HandoffRecord) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        connection.execute(
            "INSERT INTO handoff_packages (
                 id, workspace_id, source_terminal_id, title, package_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
                 workspace_id = excluded.workspace_id,
                 source_terminal_id = excluded.source_terminal_id,
                 title = excluded.title,
                 package_json = excluded.package_json,
                 updated_at = excluded.updated_at",
            params![
                record.id,
                record.workspace_id,
                record.source_terminal_id,
                record.title,
                record.package_json,
                record.created_at,
                record.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_handoff_package(&self, package_id: &str) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        connection.execute("DELETE FROM handoff_packages WHERE id = ?1", [package_id])?;
        Ok(())
    }

    pub fn save_agent_sessions(&self, sessions: &[AgentSession]) -> Result<(), DatabaseError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let transaction = connection.transaction()?;

        {
            let mut statement = transaction.prepare(
                "INSERT INTO agent_sessions (
                     id, agent_type, native_session_id, project_path, model_name,
                     title, summary, branch, status, message_count, transcript_path,
                     created_at, last_used_at, codex_subagent_json
                 )
                 VALUES (
                     ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14
                 )
                 ON CONFLICT(agent_type, native_session_id) DO UPDATE SET
                     project_path = excluded.project_path,
                     model_name = excluded.model_name,
                     title = excluded.title,
                     summary = excluded.summary,
                     branch = excluded.branch,
                     status = excluded.status,
                     message_count = excluded.message_count,
                     transcript_path = excluded.transcript_path,
                     created_at = excluded.created_at,
                     last_used_at = excluded.last_used_at,
                     codex_subagent_json = excluded.codex_subagent_json",
            )?;

            for session in sessions {
                statement.execute(params![
                    session.id,
                    session.agent_type,
                    session.native_session_id,
                    session.project_path,
                    session.model_name,
                    session.title,
                    session.summary,
                    session.branch,
                    session.status,
                    session.message_count,
                    session.transcript_path,
                    session.created_at,
                    session.last_used_at,
                    session
                        .codex_subagent
                        .as_ref()
                        .map(serde_json::to_string)
                        .transpose()?,
                ])?;
            }
        }

        transaction.commit()?;
        Ok(())
    }

    pub fn list_agent_sessions(&self) -> Result<Vec<AgentSession>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT
                 id, agent_type, native_session_id, project_path, model_name,
                 title, summary, branch, status, message_count, transcript_path,
                 created_at, last_used_at, codex_subagent_json
             FROM agent_sessions
             ORDER BY last_used_at DESC",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(AgentSession {
                id: row.get(0)?,
                agent_type: row.get(1)?,
                native_session_id: row.get(2)?,
                account_profile_id: None,
                project_path: row.get(3)?,
                model_name: row.get(4)?,
                title: row.get(5)?,
                summary: row.get(6)?,
                branch: row.get(7)?,
                status: row.get(8)?,
                message_count: row.get(9)?,
                transcript_path: row.get(10)?,
                created_at: row.get(11)?,
                last_used_at: row.get(12)?,
                codex_subagent: row
                    .get::<_, Option<String>>(13)?
                    .map(|metadata| serde_json::from_str(&metadata))
                    .transpose()
                    .map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            13,
                            rusqlite::types::Type::Text,
                            Box::new(error),
                        )
                    })?,
            })
        })?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(DatabaseError::from)
    }

    pub fn save_agent_events(&self, events: &[AgentEvent]) -> Result<(), DatabaseError> {
        // Called once a second by the poll; an empty batch must not pay for a transaction commit.
        if events.is_empty() {
            return Ok(());
        }
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let transaction = connection.transaction()?;

        {
            let mut statement = transaction.prepare(
                "INSERT OR IGNORE INTO agent_events (
                     event_key, agent_type, native_session_id, terminal_id,
                     event_type, detail_json, created_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            for event in events {
                statement.execute(params![
                    event.event_key,
                    event.agent_type,
                    event.native_session_id,
                    event.terminal_id,
                    event.event_type,
                    compact_event_detail(&event.detail),
                    event.created_at,
                ])?;
            }
        }

        // Trimming here rather than only at startup is what keeps a long-running session bounded;
        // it is an indexed lookup that usually deletes nothing, and only runs when events arrived.
        prune_excess_agent_events(&transaction)?;

        transaction.commit()?;
        Ok(())
    }

    pub fn list_agent_events(
        &self,
        terminal_id: Option<&str>,
    ) -> Result<Vec<AgentEvent>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let sql = if terminal_id.is_some() {
            "SELECT
                 event_key, agent_type, native_session_id, terminal_id,
                 event_type, detail_json, created_at
             FROM agent_events
             WHERE terminal_id = ?1
             ORDER BY created_at DESC
             LIMIT 250"
        } else {
            "SELECT
                 event_key, agent_type, native_session_id, terminal_id,
                 event_type, detail_json, created_at
             FROM agent_events
             ORDER BY created_at DESC
             LIMIT 250"
        };
        let mut statement = connection.prepare(sql)?;
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<AgentEvent> {
            let detail: String = row.get(5)?;
            Ok(AgentEvent {
                event_key: row.get(0)?,
                agent_type: row.get(1)?,
                native_session_id: row.get(2)?,
                terminal_id: row.get(3)?,
                event_type: row.get(4)?,
                detail: serde_json::from_str(&detail).unwrap_or(Value::Null),
                created_at: row.get(6)?,
            })
        };
        let events = match terminal_id {
            Some(terminal_id) => statement
                .query_map([terminal_id], map_row)?
                .collect::<Result<Vec<_>, _>>()?,
            None => statement
                .query_map([], map_row)?
                .collect::<Result<Vec<_>, _>>()?,
        };
        Ok(events)
    }

    pub fn list_model_profiles(&self) -> Result<Vec<ModelProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(&format!(
            "SELECT {MODEL_PROFILE_COLUMNS}
             FROM model_profiles
             ORDER BY is_default DESC, provider, name"
        ))?;
        let rows = statement.query_map([], model_profile_from_row)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(DatabaseError::from)
    }

    pub fn find_model_profile(
        &self,
        profile_id: &str,
    ) -> Result<Option<ModelProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(&format!(
            "SELECT {MODEL_PROFILE_COLUMNS}
             FROM model_profiles
             WHERE id = ?1"
        ))?;
        let mut rows = statement.query_map([profile_id], model_profile_from_row)?;
        rows.next().transpose().map_err(DatabaseError::from)
    }

    pub fn save_model_profile(&self, profile: &ModelProfile) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let now = unix_timestamp_millis();
        if profile.is_default {
            connection.execute("UPDATE model_profiles SET is_default = 0", [])?;
        }
        // The pre-split columns are still NOT NULL, so they keep mirroring whichever side is on.
        let (legacy_protocol, legacy_model, legacy_base_url) = if profile.claude_enabled {
            ("anthropic", &profile.claude_model, &profile.claude_base_url)
        } else {
            ("openai", &profile.codex_model, &profile.codex_base_url)
        };
        connection.execute(
            "INSERT INTO model_profiles (
                 id, name, provider, model, base_url, credential_target,
                 api_protocol, is_default, created_at, updated_at,
                 claude_enabled, claude_model, claude_base_url,
                 codex_enabled, codex_model, codex_base_url,
                 plan_alert_threshold, claude_context_1m, claude_effort, codex_reasoning_effort
             )
             VALUES (
                 ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                 ?17, ?18, ?19
             )
             ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name,
                 provider = excluded.provider,
                 model = excluded.model,
                 base_url = excluded.base_url,
                 credential_target = excluded.credential_target,
                 api_protocol = excluded.api_protocol,
                 is_default = excluded.is_default,
                 updated_at = excluded.updated_at,
                 claude_enabled = excluded.claude_enabled,
                 claude_model = excluded.claude_model,
                 claude_base_url = excluded.claude_base_url,
                 codex_enabled = excluded.codex_enabled,
                 codex_model = excluded.codex_model,
                 codex_base_url = excluded.codex_base_url,
                 plan_alert_threshold = excluded.plan_alert_threshold,
                 claude_context_1m = excluded.claude_context_1m,
                 claude_effort = excluded.claude_effort,
                 codex_reasoning_effort = excluded.codex_reasoning_effort",
            params![
                profile.id,
                profile.name,
                profile.provider,
                legacy_model,
                legacy_base_url,
                profile.credential_target,
                legacy_protocol,
                profile.is_default,
                now,
                profile.claude_enabled,
                profile.claude_model,
                profile.claude_base_url,
                profile.codex_enabled,
                profile.codex_model,
                profile.codex_base_url,
                profile.plan_alert_threshold,
                profile.claude_context_1m,
                profile.claude_effort,
                profile.codex_reasoning_effort,
            ],
        )?;
        Ok(())
    }

    pub fn delete_model_profile(&self, profile_id: &str) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        connection.execute("DELETE FROM model_profiles WHERE id = ?1", [profile_id])?;
        Ok(())
    }

    pub fn list_mcp_profiles(&self) -> Result<Vec<McpProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement =
            connection.prepare("SELECT id, name, config_json FROM mcp_profiles ORDER BY name")?;
        let rows = statement.query_map([], |row| {
            Ok(McpProfile {
                id: row.get(0)?,
                name: row.get(1)?,
                config_json: row.get(2)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(DatabaseError::from)
    }

    pub fn find_mcp_profile(&self, profile_id: &str) -> Result<Option<McpProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement =
            connection.prepare("SELECT id, name, config_json FROM mcp_profiles WHERE id = ?1")?;
        let mut rows = statement.query_map([profile_id], |row| {
            Ok(McpProfile {
                id: row.get(0)?,
                name: row.get(1)?,
                config_json: row.get(2)?,
            })
        })?;
        rows.next().transpose().map_err(DatabaseError::from)
    }

    pub fn save_mcp_profile(&self, profile: &McpProfile) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let now = unix_timestamp_millis();
        connection.execute(
            "INSERT INTO mcp_profiles (id, name, config_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name,
                 config_json = excluded.config_json,
                 updated_at = excluded.updated_at",
            params![profile.id, profile.name, profile.config_json, now],
        )?;
        Ok(())
    }

    pub fn delete_mcp_profile(&self, profile_id: &str) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        connection.execute("DELETE FROM mcp_profiles WHERE id = ?1", [profile_id])?;
        Ok(())
    }

    pub fn list_network_profiles(&self) -> Result<Vec<NetworkProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT
                 id, name, scope, workspace_id, enabled, is_default,
                 http_proxy, https_proxy, all_proxy, no_proxy,
                 npm_registry, npm_proxy, npm_https_proxy, npm_strict_ssl,
                 npm_ca_path, proxy_username, credential_target
             FROM network_profiles
             ORDER BY is_default DESC, scope, name",
        )?;
        let rows = statement.query_map([], network_profile_from_row)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(DatabaseError::from)
    }

    pub fn find_network_profile(
        &self,
        profile_id: &str,
    ) -> Result<Option<NetworkProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT
                 id, name, scope, workspace_id, enabled, is_default,
                 http_proxy, https_proxy, all_proxy, no_proxy,
                 npm_registry, npm_proxy, npm_https_proxy, npm_strict_ssl,
                 npm_ca_path, proxy_username, credential_target
             FROM network_profiles
             WHERE id = ?1",
        )?;
        let mut rows = statement.query_map([profile_id], network_profile_from_row)?;
        rows.next().transpose().map_err(DatabaseError::from)
    }

    pub fn find_effective_network_profile(
        &self,
        workspace_id: Option<&str>,
    ) -> Result<Option<NetworkProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT
                 id, name, scope, workspace_id, enabled, is_default,
                 http_proxy, https_proxy, all_proxy, no_proxy,
                 npm_registry, npm_proxy, npm_https_proxy, npm_strict_ssl,
                 npm_ca_path, proxy_username, credential_target
             FROM network_profiles
             WHERE enabled = 1
               AND is_default = 1
               AND (
                   scope = 'global'
                   OR (scope = 'workspace' AND workspace_id = ?1)
               )
             ORDER BY
                 CASE
                     WHEN scope = 'workspace' AND workspace_id = ?1 THEN 0
                     ELSE 1
                 END,
                 name
             LIMIT 1",
        )?;
        let mut rows = statement.query_map([workspace_id], network_profile_from_row)?;
        rows.next().transpose().map_err(DatabaseError::from)
    }

    pub fn save_network_profile(&self, profile: &NetworkProfile) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let now = unix_timestamp_millis();
        if profile.is_default {
            if profile.scope == "workspace" {
                connection.execute(
                    "UPDATE network_profiles
                     SET is_default = 0
                     WHERE scope = 'workspace' AND workspace_id = ?1",
                    [profile.workspace_id.as_deref()],
                )?;
            } else {
                connection.execute(
                    "UPDATE network_profiles SET is_default = 0 WHERE scope = 'global'",
                    [],
                )?;
            }
        }
        connection.execute(
            "INSERT INTO network_profiles (
                 id, name, scope, workspace_id, enabled, is_default,
                 http_proxy, https_proxy, all_proxy, no_proxy,
                 npm_registry, npm_proxy, npm_https_proxy, npm_strict_ssl,
                 npm_ca_path, proxy_username, credential_target, created_at, updated_at
             )
             VALUES (
                 ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                 ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18
             )
             ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name,
                 scope = excluded.scope,
                 workspace_id = excluded.workspace_id,
                 enabled = excluded.enabled,
                 is_default = excluded.is_default,
                 http_proxy = excluded.http_proxy,
                 https_proxy = excluded.https_proxy,
                 all_proxy = excluded.all_proxy,
                 no_proxy = excluded.no_proxy,
                 npm_registry = excluded.npm_registry,
                 npm_proxy = excluded.npm_proxy,
                 npm_https_proxy = excluded.npm_https_proxy,
                 npm_strict_ssl = excluded.npm_strict_ssl,
                 npm_ca_path = excluded.npm_ca_path,
                 proxy_username = excluded.proxy_username,
                 credential_target = excluded.credential_target,
                 updated_at = excluded.updated_at",
            params![
                profile.id,
                profile.name,
                profile.scope,
                profile.workspace_id,
                profile.enabled,
                profile.is_default,
                profile.http_proxy,
                profile.https_proxy,
                profile.all_proxy,
                profile.no_proxy,
                profile.npm_registry,
                profile.npm_proxy,
                profile.npm_https_proxy,
                profile.npm_strict_ssl,
                profile.npm_ca_path,
                profile.proxy_username,
                profile.credential_target,
                now,
            ],
        )?;
        Ok(())
    }

    pub fn delete_network_profile(&self, profile_id: &str) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        connection.execute("DELETE FROM network_profiles WHERE id = ?1", [profile_id])?;
        Ok(())
    }

    pub fn list_account_profiles(&self) -> Result<Vec<AccountProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT id, name, agent_type, config_dir, is_default, is_system, login_method
             FROM account_profiles
             ORDER BY agent_type, is_default DESC, is_system DESC, name",
        )?;
        let rows = statement.query_map([], account_profile_from_row)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(DatabaseError::from)
    }

    pub fn find_account_profile(
        &self,
        profile_id: &str,
    ) -> Result<Option<AccountProfile>, DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "SELECT id, name, agent_type, config_dir, is_default, is_system, login_method
             FROM account_profiles
             WHERE id = ?1",
        )?;
        let mut rows = statement.query_map([profile_id], account_profile_from_row)?;
        rows.next().transpose().map_err(DatabaseError::from)
    }

    pub fn save_account_profile(&self, profile: &AccountProfile) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let now = unix_timestamp_millis();
        if profile.is_default {
            connection.execute(
                "UPDATE account_profiles SET is_default = 0 WHERE agent_type = ?1",
                [&profile.agent_type],
            )?;
        }
        connection.execute(
            "INSERT INTO account_profiles (
                 id, name, agent_type, config_dir, is_default, is_system, login_method, created_at, updated_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
             ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name,
                 agent_type = excluded.agent_type,
                 config_dir = excluded.config_dir,
                 is_default = excluded.is_default,
                 login_method = excluded.login_method,
                 updated_at = excluded.updated_at",
            params![
                profile.id,
                profile.name,
                profile.agent_type,
                profile.config_dir,
                profile.is_default,
                profile.is_system,
                profile.login_method.as_str(),
                now,
            ],
        )?;
        Ok(())
    }

    pub fn delete_account_profile(&self, profile_id: &str) -> Result<(), DatabaseError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| DatabaseError::LockPoisoned)?;
        let deleted_default_agent: Option<String> = connection
            .query_row(
                "SELECT agent_type FROM account_profiles WHERE id = ?1 AND is_system = 0 AND is_default = 1",
                [profile_id],
                |row| row.get(0),
            )
            .optional()?;
        connection.execute(
            "DELETE FROM account_profiles WHERE id = ?1 AND is_system = 0",
            [profile_id],
        )?;
        // Restoring the system account as default avoids leaving an agent with no default account.
        if let Some(agent_type) = deleted_default_agent {
            connection.execute(
                "UPDATE account_profiles SET is_default = 1 WHERE agent_type = ?1 AND is_system = 1",
                [agent_type],
            )?;
        }
        Ok(())
    }
}

fn ensure_default_profile(connection: &Connection) -> Result<(), DatabaseError> {
    let profile_count: i64 =
        connection.query_row("SELECT COUNT(*) FROM model_profiles", [], |row| row.get(0))?;
    if profile_count == 0 {
        let now = unix_timestamp_millis();
        // The two official endpoints each serve one agent, so neither profile enables the other.
        connection.execute(
            "INSERT INTO model_profiles (
                 id, name, provider, model, api_protocol, is_default, created_at, updated_at,
                 claude_enabled, claude_model, codex_enabled, codex_model
             )
             VALUES ('claude-default', 'Claude Sonnet', 'Anthropic', 'sonnet',
                     'anthropic', 1, ?1, ?1, 1, 'sonnet', 0, '')",
            [now],
        )?;
        connection.execute(
            "INSERT INTO model_profiles (
                 id, name, provider, model, api_protocol, is_default, created_at, updated_at,
                 claude_enabled, claude_model, codex_enabled, codex_model
             )
             VALUES ('codex-default', 'Codex configured default', 'OpenAI', '',
                     'openai', 0, ?1, ?1, 0, '', 1, '')",
            [now],
        )?;
    }
    Ok(())
}

fn migrate_legacy_minimax_m3_model(connection: &Connection) -> Result<(), DatabaseError> {
    let now = unix_timestamp_millis();
    connection.execute(
        "UPDATE model_profiles
         SET model = ?1, updated_at = ?2
         WHERE provider COLLATE NOCASE = 'MiniMax' AND model = ?3",
        params![MINIMAX_M3_MODEL, now, LEGACY_MINIMAX_M3_MODEL],
    )?;
    connection.execute(
        "UPDATE model_profiles
         SET claude_model = ?1, updated_at = ?2
         WHERE provider COLLATE NOCASE = 'MiniMax' AND claude_model = ?3",
        params![MINIMAX_M3_MODEL, now, LEGACY_MINIMAX_M3_MODEL],
    )?;
    connection.execute(
        "UPDATE workspaces
         SET layout_json = replace(layout_json, ?1, ?2), updated_at = ?3
         WHERE instr(layout_json, ?1) > 0",
        params![LEGACY_MINIMAX_M3_MODEL, MINIMAX_M3_MODEL, now],
    )?;
    Ok(())
}

fn migrate_codex_default_model_profile(connection: &Connection) -> Result<(), DatabaseError> {
    // Only the untouched seeded profile is ours to migrate; explicit user choices stay pinned.
    connection.execute(
        "UPDATE model_profiles SET name='Codex configured default', model='', codex_model=''
        WHERE id='codex-default' AND name='GPT-5.6 Sol' AND provider='OpenAI'
        AND model='gpt-5.6-sol' AND codex_model='gpt-5.6-sol' AND created_at=updated_at
        AND credential_target IS NULL AND (codex_base_url IS NULL OR codex_base_url='')",
        [],
    )?;
    Ok(())
}

/// Column order every model profile query selects, so the row mapper can index it positionally.
const MODEL_PROFILE_COLUMNS: &str = "id, name, provider, credential_target, is_default, \
     claude_enabled, claude_model, claude_base_url, \
     codex_enabled, codex_model, codex_base_url, plan_alert_threshold,      claude_context_1m, claude_effort, codex_reasoning_effort";

fn model_profile_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ModelProfile> {
    let credential_target: Option<String> = row.get(3)?;
    Ok(ModelProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        provider: row.get(2)?,
        has_credential: credential_target.is_some(),
        credential_target,
        is_default: row.get(4)?,
        claude_enabled: row.get(5)?,
        claude_model: row.get(6)?,
        claude_base_url: row.get(7)?,
        codex_enabled: row.get(8)?,
        codex_model: row.get(9)?,
        codex_base_url: row.get(10)?,
        plan_alert_threshold: row.get(11)?,
        claude_context_1m: row.get(12)?,
        claude_effort: row.get(13)?,
        codex_reasoning_effort: row.get(14)?,
    })
}

fn network_profile_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<NetworkProfile> {
    let credential_target: Option<String> = row.get(16)?;
    Ok(NetworkProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        scope: row.get(2)?,
        workspace_id: row.get(3)?,
        enabled: row.get(4)?,
        is_default: row.get(5)?,
        http_proxy: row.get(6)?,
        https_proxy: row.get(7)?,
        all_proxy: row.get(8)?,
        no_proxy: row.get(9)?,
        npm_registry: row.get(10)?,
        npm_proxy: row.get(11)?,
        npm_https_proxy: row.get(12)?,
        npm_strict_ssl: row.get(13)?,
        npm_ca_path: row.get(14)?,
        proxy_username: row.get(15)?,
        has_credential: credential_target.is_some(),
        credential_target,
    })
}

fn account_profile_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AccountProfile> {
    Ok(AccountProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        agent_type: row.get(2)?,
        config_dir: row.get(3)?,
        is_default: row.get(4)?,
        is_system: row.get(5)?,
        login_method: serde_json::from_value(Value::String(row.get(6)?)).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                6,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?,
        authenticated: false,
        diagnostic: String::new(),
    })
}

fn unix_timestamp_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};

    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

fn migrate_codex_subagent_metadata(connection: &Connection) -> Result<(), DatabaseError> {
    match connection.execute(
        "ALTER TABLE agent_sessions ADD COLUMN codex_subagent_json TEXT",
        [],
    ) {
        Ok(_) => Ok(()),
        Err(rusqlite::Error::SqliteFailure(_, Some(message)))
            if message.contains("duplicate column") =>
        {
            Ok(())
        }
        Err(error) => Err(error.into()),
    }
}

fn run_account_login_migration(connection: &Connection) -> Result<(), DatabaseError> {
    let mut columns = connection.prepare("PRAGMA table_info(account_profiles)")?;
    let names = columns
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    if !names.iter().any(|name| name == "login_method") {
        connection.execute_batch(ACCOUNT_LOGIN_MIGRATION)?;
    }
    Ok(())
}

/// Widens `account_profiles` CHECK constraints to support OpenCode, Pi, and Grok accounts and
/// seeds their system accounts idempotently.
fn run_multi_agent_accounts_migration(connection: &Connection) -> Result<(), DatabaseError> {
    let table_sql: String = connection
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'account_profiles'",
            [],
            |row| row.get(0),
        )
        .unwrap_or_default();
    if !table_sql.contains("'opencode'")
        || !table_sql.contains("'interactive'")
        || !table_sql.contains("'kimi'")
    {
        connection.execute_batch(
            "BEGIN TRANSACTION;
            CREATE TABLE account_profiles_v2 (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                agent_type TEXT NOT NULL CHECK (agent_type IN ('claude', 'codex', 'opencode', 'pi', 'grok', 'kimi')),
                config_dir TEXT,
                is_default INTEGER NOT NULL DEFAULT 0,
                is_system INTEGER NOT NULL DEFAULT 0,
                login_method TEXT NOT NULL DEFAULT 'browser'
                    CHECK (login_method IN ('browser', 'console', 'sso', 'device-code', 'interactive')),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            INSERT INTO account_profiles_v2 (
                id, name, agent_type, config_dir, is_default, is_system, login_method, created_at, updated_at
            )
            SELECT id, name, agent_type, config_dir, is_default, is_system, login_method, created_at, updated_at
            FROM account_profiles;
            DROP TABLE account_profiles;
            ALTER TABLE account_profiles_v2 RENAME TO account_profiles;
            CREATE INDEX IF NOT EXISTS idx_account_profiles_agent
                ON account_profiles(agent_type, is_default DESC, name);
            COMMIT;",
        )?;
    }
    let now = unix_timestamp_millis();
    for (id, name, agent_type, login_method) in [
        ("opencode-system", "系统 OpenCode 账号", "opencode", "browser"),
        ("pi-system", "系统 Pi 账号", "pi", "interactive"),
        ("grok-system", "系统 Grok 账号", "grok", "browser"),
        ("kimi-system", "系统 Kimi Code 账号", "kimi", "interactive"),
    ] {
        let has_default: i64 = connection.query_row(
            "SELECT COUNT(*) FROM account_profiles WHERE agent_type = ?1 AND is_default = 1",
            [agent_type],
            |row| row.get(0),
        )?;
        let is_default = i64::from(has_default == 0);
        connection.execute(
            "INSERT OR IGNORE INTO account_profiles (
                 id, name, agent_type, config_dir, is_default, is_system, login_method, created_at, updated_at
             ) VALUES (?1, ?2, ?3, NULL, ?4, 1, ?5, ?6, ?6)",
            params![id, name, agent_type, is_default, login_method, now],
        )?;
    }
    Ok(())
}

fn run_api_protocol_migration(connection: &Connection) -> Result<(), DatabaseError> {
    if let Err(error) = connection.execute_batch(API_PROTOCOL_MIGRATION) {
        match error {
            rusqlite::Error::SqliteFailure(_, Some(ref message))
                if message.contains("duplicate column") =>
            {
                // Column already exists — migration is a no-op
            }
            other => return Err(other.into()),
        }
    }
    Ok(())
}

/// Adds the per-agent columns, one statement at a time.
///
/// `execute_batch` abandons the rest of the batch at the first error, so a run interrupted partway
/// would leave the remaining columns missing forever. Applying each `ALTER` on its own and
/// swallowing only "duplicate column" lets a half-applied migration finish on the next startup.
fn run_provider_profile_migration(connection: &Connection) -> Result<(), DatabaseError> {
    for migration in [
        PROVIDER_PROFILE_MIGRATION,
        PROVIDER_PLAN_MIGRATION,
        REASONING_EFFORT_MIGRATION,
    ] {
        let sql: String = migration
            .lines()
            .filter(|line| !line.trim_start().starts_with("--"))
            .collect::<Vec<_>>()
            .join("\n");
        for statement in sql
            .split(';')
            .map(str::trim)
            .filter(|statement| !statement.is_empty())
        {
            match connection.execute(statement, []) {
                Ok(_) => {}
                Err(rusqlite::Error::SqliteFailure(_, Some(ref message)))
                    if message.contains("duplicate column") => {}
                Err(other) => return Err(other.into()),
            }
        }
    }
    Ok(())
}

/// Drops events past the retention window on every startup.
///
/// The table grew without bound — thirty thousand rows carrying six kilobytes each — and every
/// startup read its newest rows through a full scan. The read is fixed by an index; this keeps the
/// table from growing back into a problem. Deleting by `created_at` walks that same index.
fn prune_stale_agent_events(connection: &Connection) -> Result<(), DatabaseError> {
    let cutoff = unix_timestamp_millis() - AGENT_EVENT_RETENTION_MS;
    connection.execute("DELETE FROM agent_events WHERE created_at < ?1", [cutoff])?;
    prune_excess_agent_events(connection)?;
    Ok(())
}

/// Drops the events past the retained count, oldest first.
///
/// The cutoff is the timestamp of the oldest event that should survive, so events sharing that
/// timestamp survive alongside it — keeping one row too many is the safe side of that boundary.
fn prune_excess_agent_events(connection: &Connection) -> Result<(), DatabaseError> {
    connection.execute(
        "DELETE FROM agent_events
         WHERE created_at < (
             SELECT created_at FROM agent_events
             ORDER BY created_at DESC
             LIMIT 1 OFFSET ?1
         )",
        params![MAX_RETAINED_AGENT_EVENTS - 1],
    )?;
    Ok(())
}

/// Encodes an event's detail, keeping only what is read back once the payload grows large.
///
/// Re-encoding bounds what a single event can cost the poll that reads it every second, which
/// pruning by age or by count cannot do on its own — neither of them limits the size of a row.
fn compact_event_detail(detail: &Value) -> String {
    let encoded = serde_json::to_string(detail).unwrap_or_else(|_| "null".to_owned());
    if encoded.len() <= MAX_EVENT_DETAIL_BYTES {
        return encoded;
    }
    let mut kept = Map::new();
    if let Some(fields) = detail.as_object() {
        for name in RETAINED_EVENT_DETAIL_FIELDS {
            if let Some(value) = fields.get(name) {
                kept.insert((*name).to_owned(), shorten_detail_value(value));
            }
        }
    }
    kept.insert(TRUNCATED_DETAIL_FIELD.to_owned(), Value::Bool(true));
    serde_json::to_string(&Value::Object(kept)).unwrap_or_else(|_| "null".to_owned())
}

/// Cuts a long string down to what the UI can show, leaving every other kind of value alone.
fn shorten_detail_value(value: &Value) -> Value {
    match value {
        Value::String(text) if text.chars().count() > MAX_EVENT_DETAIL_FIELD_CHARS => {
            Value::String(text.chars().take(MAX_EVENT_DETAIL_FIELD_CHARS).collect())
        }
        other => other.clone(),
    }
}

/// Brings stored events under the same limit new ones are written with.
///
/// Databases written before the limit existed hold details of up to 2 MB each, and the poll reads
/// the newest 250 of them back every second. Rows already within the limit are not touched, which
/// is what makes this safe to re-run: after the first pass it matches nothing.
///
/// The oversized rows are loaded one at a time on purpose — the whole set is what made the file
/// large in the first place, and reading it into memory to shrink it would defeat the point.
fn compact_stored_agent_events(connection: &Connection) -> Result<usize, DatabaseError> {
    let keys: Vec<String> = {
        let mut statement = connection
            .prepare("SELECT event_key FROM agent_events WHERE length(detail_json) > ?1")?;
        let rows = statement.query_map(params![MAX_EVENT_DETAIL_BYTES as i64], |row| row.get(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    if keys.is_empty() {
        return Ok(0);
    }

    let transaction = connection.unchecked_transaction()?;
    {
        let mut read =
            transaction.prepare("SELECT detail_json FROM agent_events WHERE event_key = ?1")?;
        let mut write =
            transaction.prepare("UPDATE agent_events SET detail_json = ?2 WHERE event_key = ?1")?;
        for key in &keys {
            let stored: String = read.query_row(params![key], |row| row.get(0))?;
            let detail = serde_json::from_str(&stored).unwrap_or(Value::Null);
            write.execute(params![key, compact_event_detail(&detail)])?;
        }
    }
    transaction.commit()?;
    Ok(keys.len())
}

/// Moves a pre-split profile onto the side its protocol served.
///
/// Those profiles carry one endpoint, so only the matching agent can reach the provider — turning
/// the other side on would hand it a base URL that answers a different protocol. Rows already
/// carrying a model on either side are left alone, which is what makes this safe to re-run.
fn split_legacy_single_protocol_profiles(connection: &Connection) -> Result<(), DatabaseError> {
    connection.execute(
        "UPDATE model_profiles
         SET claude_model = model,
             claude_base_url = base_url,
             claude_enabled = 1,
             codex_enabled = 0
         WHERE api_protocol = 'anthropic' AND claude_model = '' AND codex_model = ''",
        [],
    )?;
    connection.execute(
        "UPDATE model_profiles
         SET codex_model = model,
             codex_base_url = base_url,
             codex_enabled = 1,
             claude_enabled = 0
         WHERE api_protocol = 'openai' AND claude_model = '' AND codex_model = ''",
        [],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset_database() -> WorkspaceDatabase {
        let database = WorkspaceDatabase {
            connection: Mutex::new(Connection::open_in_memory().unwrap()),
        };
        database
            .connection
            .lock()
            .unwrap()
            .execute_batch(V05_ASSETS_MIGRATION)
            .unwrap();
        database
    }

    #[test]
    fn upserts_one_live_draft_per_terminal_and_keeps_history() {
        let database = asset_database();
        let mut draft = PromptAsset {
            id: "draft:terminal-1".into(),
            workspace_id: "workspace-1".into(),
            terminal_id: Some("terminal-1".into()),
            terminal_name: "Claude 1".into(),
            agent_type: "claude".into(),
            kind: "draft".into(),
            content: "first draft".into(),
            redacted: false,
            favorite: false,
            pinned: false,
            created_at: 1,
            updated_at: 1,
        };
        database.save_prompt_asset(&draft).unwrap();
        draft.content = "latest draft".into();
        draft.updated_at = 2;
        database.save_prompt_asset(&draft).unwrap();

        let mut history = draft.clone();
        history.id = "prompt:1".into();
        history.kind = "history".into();
        history.content = "submitted".into();
        database.save_prompt_asset(&history).unwrap();

        let stored = database.list_prompt_assets(Some("workspace-1")).unwrap();
        assert_eq!(stored.len(), 2);
        assert_eq!(
            stored
                .iter()
                .find(|item| item.kind == "draft")
                .unwrap()
                .content,
            "latest draft"
        );

        database.delete_prompt_asset(&draft.id).unwrap();
        let stored = database.list_prompt_assets(Some("workspace-1")).unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].kind, "history");
    }

    #[test]
    fn saves_and_deletes_handoff_packages_by_workspace() {
        let database = asset_database();
        let record = HandoffRecord {
            id: "handoff-1".into(),
            workspace_id: "workspace-1".into(),
            source_terminal_id: Some("terminal-1".into()),
            title: "Termexo handoff".into(),
            package_json: r#"{"format":"termexo-handoff","version":1}"#.into(),
            created_at: 1,
            updated_at: 2,
        };
        record.validate().unwrap();
        database.save_handoff_package(&record).unwrap();

        let stored = database.list_handoff_packages(Some("workspace-1")).unwrap();
        assert_eq!(stored, vec![record.clone()]);

        database.delete_handoff_package(&record.id).unwrap();
        assert!(database.list_handoff_packages(None).unwrap().is_empty());
    }

    fn event_database() -> WorkspaceDatabase {
        let database = WorkspaceDatabase {
            connection: Mutex::new(Connection::open_in_memory().unwrap()),
        };
        {
            let connection = database.connection.lock().unwrap();
            connection.execute_batch(AGENT_MIGRATION).unwrap();
            connection
                .execute_batch(AGENT_EVENT_INDEX_MIGRATION)
                .unwrap();
        }
        database
    }

    fn tool_event(key: &str, created_at: i64, result: &str) -> AgentEvent {
        AgentEvent {
            event_key: key.into(),
            agent_type: "claude".into(),
            native_session_id: None,
            terminal_id: "terminal-1".into(),
            event_type: "tool.completed".into(),
            detail: serde_json::json!({ "tool_name": "Read", "tool_result": result }),
            created_at,
        }
    }

    fn stored_detail(database: &WorkspaceDatabase, key: &str) -> Value {
        let connection = database.connection.lock().unwrap();
        let stored: String = connection
            .query_row(
                "SELECT detail_json FROM agent_events WHERE event_key = ?1",
                params![key],
                |row| row.get(0),
            )
            .unwrap();
        serde_json::from_str(&stored).unwrap()
    }

    /// A tool's result arrives in full and the UI reads a couple of short fields out of it. The
    /// poll re-reads the newest events every second, so an unbounded detail is paid for every
    /// second the app is open.
    #[test]
    fn an_oversized_event_detail_keeps_only_what_is_read_back() {
        let database = event_database();
        let huge = "x".repeat(MAX_EVENT_DETAIL_BYTES * 2);

        database
            .save_agent_events(&[tool_event("event-1", 10, &huge)])
            .unwrap();

        let detail = stored_detail(&database, "event-1");
        assert_eq!(detail["tool_name"], "Read");
        assert_eq!(detail[TRUNCATED_DETAIL_FIELD], Value::Bool(true));
        // The payload the UI never reads is gone rather than merely shortened.
        assert!(detail.get("tool_result").is_none());
    }

    #[test]
    fn an_event_detail_within_the_limit_is_stored_unchanged() {
        let database = event_database();

        database
            .save_agent_events(&[tool_event("event-1", 10, "three lines of output")])
            .unwrap();

        let detail = stored_detail(&database, "event-1");
        assert_eq!(detail["tool_result"], "three lines of output");
        assert!(detail.get(TRUNCATED_DETAIL_FIELD).is_none());
    }

    /// A long string among the retained fields is cut to what the UI can show, rather than being
    /// kept whole and reintroducing the cost the cap exists to remove.
    #[test]
    fn a_retained_field_that_is_itself_huge_is_shortened() {
        let database = event_database();
        let mut event = tool_event("event-1", 10, &"x".repeat(MAX_EVENT_DETAIL_BYTES * 2));
        event.detail["message"] = Value::String("m".repeat(MAX_EVENT_DETAIL_FIELD_CHARS * 4));

        database.save_agent_events(&[event]).unwrap();

        let detail = stored_detail(&database, "event-1");
        let message = detail["message"].as_str().unwrap();
        assert_eq!(message.chars().count(), MAX_EVENT_DETAIL_FIELD_CHARS);
    }

    /// Age does not bound a table whose rows have no size limit, so a count limit backs it up.
    #[test]
    fn events_past_the_retained_count_are_dropped_as_new_ones_arrive() {
        let database = event_database();
        let overflow = MAX_RETAINED_AGENT_EVENTS + 50;
        let events: Vec<AgentEvent> = (0..overflow)
            .map(|index| tool_event(&format!("event-{index}"), index, "ok"))
            .collect();

        database.save_agent_events(&events).unwrap();

        let connection = database.connection.lock().unwrap();
        let kept: i64 = connection
            .query_row("SELECT count(*) FROM agent_events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(kept, MAX_RETAINED_AGENT_EVENTS);
        // The newest survive: the oldest 50 are the ones that went.
        let oldest: i64 = connection
            .query_row("SELECT min(created_at) FROM agent_events", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(oldest, 50);
    }

    /// Databases written before the cap existed hold details of up to 2 MB each.
    #[test]
    fn stored_events_from_before_the_cap_are_compacted_once() {
        let database = event_database();
        let huge = serde_json::json!({ "tool_name": "Read", "tool_result": "x".repeat(MAX_EVENT_DETAIL_BYTES * 2) });
        {
            let connection = database.connection.lock().unwrap();
            connection
                .execute(
                    "INSERT INTO agent_events (
                         event_key, agent_type, native_session_id, terminal_id,
                         event_type, detail_json, created_at
                     ) VALUES (?1, 'claude', NULL, 'terminal-1', 'tool.completed', ?2, 10)",
                    params!["legacy-1", serde_json::to_string(&huge).unwrap()],
                )
                .unwrap();

            assert_eq!(compact_stored_agent_events(&connection).unwrap(), 1);
            // Re-running matches nothing, which is what makes it safe on every startup.
            assert_eq!(compact_stored_agent_events(&connection).unwrap(), 0);
        }

        let detail = stored_detail(&database, "legacy-1");
        assert_eq!(detail["tool_name"], "Read");
        assert!(detail.get("tool_result").is_none());
    }

    #[test]
    fn validates_prompt_and_handoff_storage_limits() {
        let invalid_draft = PromptAsset {
            id: "draft:missing-terminal".into(),
            workspace_id: "workspace-1".into(),
            terminal_id: None,
            terminal_name: "Claude".into(),
            agent_type: "claude".into(),
            kind: "draft".into(),
            content: "work".into(),
            redacted: false,
            favorite: false,
            pinned: false,
            created_at: 1,
            updated_at: 1,
        };
        assert!(invalid_draft.validate().is_err());

        let invalid_handoff = HandoffRecord {
            id: "handoff-1".into(),
            workspace_id: "workspace-1".into(),
            source_terminal_id: None,
            title: "Invalid".into(),
            package_json: "[]".into(),
            created_at: 1,
            updated_at: 1,
        };
        assert!(invalid_handoff.validate().is_err());
    }

    #[test]
    fn partial_todo_reads_isolate_invalid_documents_without_repairing_or_exposing_them() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(TODO_SNAPSHOTS_MIGRATION).unwrap();
        connection
            .execute(
                "INSERT INTO todo_snapshots (workspace_id, snapshot_json, updated_at) VALUES ('broken', 'private invalid json', 0)",
                [],
            )
            .unwrap();
        // Upgrade the legacy board, including its malformed row, as at startup.
        todo::migrate(&connection).unwrap();
        let database = WorkspaceDatabase {
            connection: Mutex::new(connection),
        };
        let board = serde_json::json!({
            "workspaceId": "good", "version": 1, "projects": [], "tasks": []
        });
        database.save_todo_snapshot("good", &board).unwrap();
        database.save_todo_snapshot("mismatch", &board).unwrap();
        assert!(database.list_todo_snapshots().is_err());
        assert_eq!(
            database.read_todo_snapshots(true).unwrap(),
            vec![
                serde_json::json!({"workspaceId": "broken", "unavailable": true}),
                board,
                serde_json::json!({"workspaceId": "mismatch", "unavailable": true}),
            ]
        );
        assert!(database.list_todo_snapshots().is_err());
    }

    #[test]
    fn saves_and_lists_workspace_snapshots() {
        // Exercise the same schema as the application, including workspace deletion.
        let database = WorkspaceDatabase::open(PathBuf::from(":memory:")).unwrap();

        let workspace = Workspace {
            id: "workspace-1".into(),
            name: "Termexo".into(),
            theme_color: "#58c7a0".into(),
            sort_order: 1,
            project_path: "D:\\dev\\termexo".into(),
            project_type: "Angular + Rust".into(),
            active_branch: "main".into(),
            favorite: true,
            last_opened_at: 10,
            layout: "columns".into(),
            grid_columns: 2,
            grid_rows: 2,
            session_approvals: Default::default(),
            common_actions: vec![CommonAction {
                pinned: true,
                environment: std::collections::HashMap::from([("NODE_ENV".into(), "development".into())]),
                id: "frontend".into(),
                name: "Frontend".into(),
                command: "npm run dev".into(),
                working_directory: "D:/dev/termexo".into(),
                description: "package.json".into(),
                category: Some("develop".into()),
                terminal_id: None,
            }],
            terminals: vec![],
        };

        let mut first_workspace = workspace.clone();
        first_workspace.id = "workspace-2".into();
        first_workspace.name = "Pinned first".into();
        first_workspace.sort_order = 0;
        first_workspace.last_opened_at = 1;

        database.save(&workspace).unwrap();
        database.save(&first_workspace).unwrap();
        let board = serde_json::json!({
            "version": 1, "workspaceId": workspace.id,
            "projects": [{"id": "project-1", "name": "Termexo"}],
            "tasks": [{"id": "task-1", "title": "Ship release"}]
        });
        database.save_todo_snapshot(&workspace.id, &board).unwrap();
        assert_eq!(database.list_todo_snapshots().unwrap(), vec![board]);
        let stored = database.list().unwrap();

        assert_eq!(stored.len(), 2);
        assert_eq!(stored[0].name, first_workspace.name);
        assert_eq!(stored[1].name, workspace.name);
        assert_eq!(stored[1].layout, workspace.layout);
        assert_eq!(stored[1].common_actions[0].command, "npm run dev");
        assert!(stored[1].common_actions[0].pinned);
        assert_eq!(stored[1].common_actions[0].category.as_deref(), Some("develop"));
        assert_eq!(stored[1].common_actions[0].environment.get("NODE_ENV").map(String::as_str), Some("development"));

        database.delete_workspace(&workspace.id).unwrap();
        assert!(database.list_todo_snapshots().unwrap().is_empty());
        let stored_after_delete = database.list().unwrap();
        assert_eq!(stored_after_delete.len(), 1);
        assert_eq!(stored_after_delete[0].id, first_workspace.id);
    }

    #[test]
    fn common_action_category_is_optional_for_legacy_snapshots() {
        let action: CommonAction = serde_json::from_value(serde_json::json!({
            "id": "dev", "name": "Dev", "command": "npm run dev",
            "workingDirectory": "D:/project"
        })).unwrap();
        assert!(action.category.is_none());
        assert!(!action.pinned);
        assert!(action.environment.is_empty());
        assert!(serde_json::to_value(action).unwrap().get("category").is_none());
    }

    #[test]
    fn keeps_terminal_launch_profiles_across_snapshots() {
        let database = WorkspaceDatabase {
            connection: Mutex::new(Connection::open_in_memory().unwrap()),
        };
        database
            .connection
            .lock()
            .unwrap()
            .execute_batch(&format!(
                "{INITIAL_MIGRATION}\n{AGENT_MIGRATION}\n{NETWORK_MIGRATION}\n{ACCOUNT_MIGRATION}"
            ))
            .unwrap();

        let workspace = Workspace {
            id: "workspace-1".into(),
            name: "Termexo".into(),
            theme_color: "#58c7a0".into(),
            sort_order: 0,
            project_path: "D:\\dev\\termexo".into(),
            project_type: "Angular + Rust".into(),
            active_branch: "main".into(),
            favorite: false,
            last_opened_at: 10,
            layout: "single".into(),
            grid_columns: 2,
            grid_rows: 2,
            session_approvals: [("claude:history".into(), "manual".into())].into(),
            common_actions: vec![],
            terminals: vec![TerminalSession {
                environment: std::collections::HashMap::from([("CUSTOM_VALUE".into(), "literal value = '$HOME'".into())]),
                common_action_id: None,
                id: "terminal-1".into(),
                name: "Claude 1".into(),
                working_directory: "D:\\dev\\termexo".into(),
                shell: "powershell".into(),
                agent_type: "claude".into(),
                status: "RUNNING".into(),
                runtime_revision: None,
                model: "GLM 4.6".into(),
                branch: "main".into(),
                command: Some("claude".into()),
                account_login: true,
                tab_pinned: true,
                native_session_id: Some("session-1".into()),
                profile_id: Some("glm-4-6".into()),
                mcp_profile_id: Some("mcp-1".into()),
                account_profile_id: Some("account-1".into()),
                approval_level: Some("full".into()),
                auto_confirm: false,
                claude_permission_mode: None,
                effort: Some("high".into()),
                fast_mode: Some(false),
                context1m: Some(false),
                mcp_profile_ids: vec!["mcp-tasks".into()],
            }],
        };

        // Desktop sends a launch revision. Old saved rows have no such field.
        let mut input = serde_json::to_value(&workspace).unwrap();
        assert!(input["terminals"][0].get("runtimeRevision").is_none());
        let legacy: Workspace = serde_json::from_value(input.clone()).unwrap();
        assert_eq!(legacy.terminals[0].id, "terminal-1");
        input["terminals"][0]["runtimeRevision"] = serde_json::json!(7);
        let incoming: Workspace = serde_json::from_value(input).unwrap();
        database.save(&incoming).unwrap();
        let stored = database.list().unwrap();
        let snapshot = serde_json::to_value(&stored[0]).unwrap();
        assert_eq!(snapshot["terminals"][0]["runtimeRevision"], 7);

        assert_eq!(stored[0].session_approvals["claude:history"], "manual");
        assert_eq!(stored[0].terminals[0].effort.as_deref(), Some("high"));
        assert_eq!(stored[0].terminals[0].fast_mode, Some(false));
        assert_eq!(stored[0].terminals[0].context1m, Some(false));
        assert_eq!(stored[0].terminals[0].mcp_profile_ids, ["mcp-tasks"]);
        assert!(stored[0].terminals[0].account_login);
        assert!(stored[0].terminals[0].tab_pinned);
        assert_eq!(stored[0].terminals[0].approval_level.as_deref(), Some("full"));
        assert_eq!(stored[0].terminals[0].environment.get("CUSTOM_VALUE").map(String::as_str), Some("literal value = '$HOME'"));
        assert_eq!(
            stored[0].terminals[0].profile_id.as_deref(),
            Some("glm-4-6")
        );
        assert_eq!(
            stored[0].terminals[0].mcp_profile_id.as_deref(),
            Some("mcp-1")
        );
    }

    #[test]
    fn late_workspace_save_keeps_the_current_launch_and_the_new_tab_name() {
        let db = WorkspaceDatabase::open(PathBuf::from(":memory:")).unwrap();
        let mut current: Workspace = serde_json::from_value(serde_json::json!({
            "id": "project", "name": "Project", "projectPath": "/project",
            "projectType": "Local", "activeBranch": "main", "favorite": false,
            "lastOpenedAt": 1, "layout": "single", "terminals": [{
                "id": "codex", "name": "Codex CLI 17", "workingDirectory": "/project",
                "shell": "sh", "agentType": "codex", "model": "default", "branch": "main",
                "runtimeRevision": 3, "status": "IDLE", "nativeSessionId": "current"
            }]
        }))
        .unwrap();
        db.save(&current).unwrap();
        let mut delayed = current.clone();
        delayed.terminals[0].name = "Renamed".into();
        delayed.terminals[0].native_session_id = Some("previous".into());
        delayed.terminals[0].status = "FAILED".into();
        for revision in [None, Some(2)] {
            delayed.terminals[0].runtime_revision = revision;
            db.save(&delayed).unwrap();
            let saved = db.list().unwrap();
            let terminal = &saved[0].terminals[0];
            assert_eq!(terminal.runtime_revision, Some(3));
            assert_eq!(terminal.status, "IDLE");
            assert_eq!(terminal.native_session_id.as_deref(), Some("current"));
            assert_eq!(terminal.name, "Renamed");
        }
        current.terminals[0].status = "FAILED".into();
        db.save(&current).unwrap();
        assert_eq!(db.list().unwrap()[0].terminals[0].status, "FAILED");
        // A confirmed attachment to revision zero is different from a missing revision.
        delayed.terminals[0].runtime_revision = Some(0);
        delayed.terminals[0].status = "IDLE".into();
        let live = [("codex".to_owned(), 0)].into();
        let event = db.save_reconciled(delayed, &live).unwrap();
        assert_eq!(event.terminals[0].runtime_revision, Some(0));
        assert_eq!(db.list().unwrap()[0].terminals[0].status, "IDLE");
    }

    #[test]
    fn restores_legacy_workspace_grid_defaults() {
        let workspace: Workspace = serde_json::from_str(
            r#"{
                "id": "workspace-legacy",
                "name": "Legacy",
                "projectPath": "D:\\dev\\legacy",
                "projectType": "Local project",
                "activeBranch": "main",
                "favorite": false,
                "lastOpenedAt": 10,
                "layout": "grid",
                "terminals": []
            }"#,
        )
        .unwrap();

        assert!(workspace.common_actions.is_empty());
        assert_eq!(workspace.grid_columns, 2);
        assert_eq!(workspace.grid_rows, 2);
        assert_eq!(workspace.theme_color, "#58c7a0");
        assert_eq!(workspace.sort_order, 0);
    }

    #[test]
    fn upserts_agent_sessions() {
        let database = WorkspaceDatabase {
            connection: Mutex::new(Connection::open_in_memory().unwrap()),
        };
        database
            .connection
            .lock()
            .unwrap()
            .execute_batch(&format!(
                "{INITIAL_MIGRATION}\n{AGENT_MIGRATION}\n{NETWORK_MIGRATION}\n{ACCOUNT_MIGRATION}"
            ))
            .unwrap();
        let session = AgentSession {
            id: "claude:session-1".into(),
            agent_type: "claude".into(),
            native_session_id: "session-1".into(),
            account_profile_id: None,
            project_path: Some("D:\\dev\\Termexo".into()),
            model_name: Some("sonnet".into()),
            title: "Implement restore".into(),
            summary: None,
            branch: Some("main".into()),
            status: "HISTORICAL".into(),
            message_count: 4,
            transcript_path: "session-1.jsonl".into(),
            created_at: 1,
            last_used_at: 2,
            codex_subagent: Some(crate::agent::CodexSubagent {
                parent_session_id: Some("main-session".into()),
            }),
        };

        database
            .save_agent_sessions(std::slice::from_ref(&session))
            .unwrap();
        database
            .save_agent_sessions(std::slice::from_ref(&session))
            .unwrap();
        let stored = database.list_agent_sessions().unwrap();

        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].native_session_id, session.native_session_id);
        assert_eq!(stored[0].codex_subagent, session.codex_subagent);
    }

    #[test]
    fn saves_model_and_mcp_profiles() {
        let database = WorkspaceDatabase {
            connection: Mutex::new(Connection::open_in_memory().unwrap()),
        };
        database
            .connection
            .lock()
            .unwrap()
            .execute_batch(&format!(
                "{INITIAL_MIGRATION}\n{AGENT_MIGRATION}\n{NETWORK_MIGRATION}\n{ACCOUNT_MIGRATION}"
            ))
            .unwrap();
        run_provider_profile_migration(&database.connection.lock().unwrap()).unwrap();
        let model = ModelProfile {
            id: "profile-1".into(),
            name: "Gateway Sonnet".into(),
            provider: "Anthropic".into(),
            credential_target: Some("model-profile:profile-1".into()),
            is_default: true,
            has_credential: true,
            claude_enabled: true,
            claude_model: "sonnet".into(),
            claude_base_url: Some("https://gateway.example.com/anthropic".into()),
            codex_enabled: true,
            codex_model: "gpt-5.6-sol".into(),
            codex_base_url: Some("https://gateway.example.com/v1".into()),
            plan_alert_threshold: 80,
            claude_context_1m: true,
            claude_effort: "high".into(),
            codex_reasoning_effort: "xhigh".into(),
        };
        let mcp = McpProfile {
            id: "mcp-1".into(),
            name: "Local tools".into(),
            config_json: r#"{"mcpServers":{}}"#.into(),
        };

        database.save_model_profile(&model).unwrap();
        database.save_mcp_profile(&mcp).unwrap();

        let profiles = database.list_model_profiles().unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].plan_alert_threshold, 80);
        assert!(profiles[0].claude_context_1m);
        assert_eq!(profiles[0].claude_effort, "high");
        assert_eq!(profiles[0].codex_reasoning_effort, "xhigh");
        assert_eq!(database.list_mcp_profiles().unwrap().len(), 1);
        assert!(
            database
                .find_model_profile("profile-1")
                .unwrap()
                .unwrap()
                .has_credential
        );
    }

    #[test]
    fn migrates_legacy_minimax_m3_profiles_and_resume_commands() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(&format!(
                "{INITIAL_MIGRATION}\n{AGENT_MIGRATION}\n{NETWORK_MIGRATION}\n{ACCOUNT_MIGRATION}"
            ))
            .unwrap();
        connection
            .execute(
                "INSERT INTO model_profiles (
                     id, name, provider, model, base_url, is_default, created_at, updated_at
                 ) VALUES ('minimax', 'MiniMax M3', 'MiniMax', ?1,
                     'https://api.minimaxi.com/anthropic', 1, 1, 1)",
                [LEGACY_MINIMAX_M3_MODEL],
            )
            .unwrap();
        run_provider_profile_migration(&connection).unwrap();
        split_legacy_single_protocol_profiles(&connection).unwrap();
        connection
            .execute(
                "INSERT INTO workspaces (
                     id, name, project_path, project_type, active_branch,
                     layout_json, created_at, updated_at, last_opened_at
                 ) VALUES ('workspace-1', 'Workspace', 'D:\\dev', 'Local', 'main', ?1, 1, 1, 1)",
                [format!(
                    r#"{{"terminals":[{{"command":"claude --model '{}' --resume session-1"}}]}}"#,
                    LEGACY_MINIMAX_M3_MODEL
                )],
            )
            .unwrap();

        migrate_legacy_minimax_m3_model(&connection).unwrap();

        let model: String = connection
            .query_row(
                "SELECT model FROM model_profiles WHERE id = 'minimax'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let layout_json: String = connection
            .query_row(
                "SELECT layout_json FROM workspaces WHERE id = 'workspace-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let claude_model: String = connection
            .query_row(
                "SELECT claude_model FROM model_profiles WHERE id = 'minimax'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(model, MINIMAX_M3_MODEL);
        assert_eq!(claude_model, MINIMAX_M3_MODEL);
        assert!(layout_json.contains(MINIMAX_M3_MODEL));
        assert!(!layout_json.contains(LEGACY_MINIMAX_M3_MODEL));
    }

    #[test]
    fn migrates_only_the_untouched_codex_seed_to_the_cli_default() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE model_profiles(id TEXT, name TEXT, provider TEXT, model TEXT, codex_model TEXT, created_at INTEGER, updated_at INTEGER, credential_target TEXT, codex_base_url TEXT);
            INSERT INTO model_profiles VALUES('codex-default','GPT-5.6 Sol','OpenAI','gpt-5.6-sol','gpt-5.6-sol',1,1,NULL,NULL);").unwrap();
        migrate_codex_default_model_profile(&connection).unwrap();
        let read = || {
            connection
                .query_row("SELECT codex_model FROM model_profiles", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap()
        };
        assert_eq!(read(), "");
        connection.execute("UPDATE model_profiles SET name='GPT-5.6 Sol',model='gpt-5.6-sol',codex_model='gpt-5.6-sol',updated_at=2", []).unwrap();
        migrate_codex_default_model_profile(&connection).unwrap();
        assert_eq!(read(), "gpt-5.6-sol");
        connection
            .execute(
                "UPDATE model_profiles SET updated_at=1,credential_target='user-key'",
                [],
            )
            .unwrap();
        migrate_codex_default_model_profile(&connection).unwrap();
        assert_eq!(read(), "gpt-5.6-sol");
    }

    #[test]
    fn moves_a_pre_split_profile_onto_the_side_its_protocol_served() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(&format!(
                "{INITIAL_MIGRATION}\n{AGENT_MIGRATION}\n{NETWORK_MIGRATION}\n{ACCOUNT_MIGRATION}"
            ))
            .unwrap();
        connection
            .execute(
                "INSERT INTO model_profiles (
                     id, name, provider, model, base_url, api_protocol,
                     is_default, created_at, updated_at
                 ) VALUES ('glm', 'GLM', 'GLM', 'glm-5.2',
                     'https://open.bigmodel.cn/api/paas/v4', 'openai', 0, 1, 1)",
                [],
            )
            .unwrap();
        run_provider_profile_migration(&connection).unwrap();

        split_legacy_single_protocol_profiles(&connection).unwrap();
        // Re-running must not disturb the result, since every migration replays on each startup.
        split_legacy_single_protocol_profiles(&connection).unwrap();

        let (claude_enabled, codex_enabled, codex_model, codex_base_url): (
            bool,
            bool,
            String,
            String,
        ) = connection
            .query_row(
                "SELECT claude_enabled, codex_enabled, codex_model, codex_base_url
                 FROM model_profiles WHERE id = 'glm'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();

        assert!(codex_enabled);
        assert_eq!(codex_model, "glm-5.2");
        assert_eq!(codex_base_url, "https://open.bigmodel.cn/api/paas/v4");
        // The Claude side has no endpoint of its own, so it stays off rather than borrowing one.
        assert!(!claude_enabled);
    }

    #[test]
    fn resolves_workspace_network_profile_before_global_default() {
        let database = WorkspaceDatabase {
            connection: Mutex::new(Connection::open_in_memory().unwrap()),
        };
        database
            .connection
            .lock()
            .unwrap()
            .execute_batch(&format!(
                "{INITIAL_MIGRATION}\n{AGENT_MIGRATION}\n{NETWORK_MIGRATION}\n{ACCOUNT_MIGRATION}"
            ))
            .unwrap();
        let global = test_network_profile("global", "global", None);
        let workspace = test_network_profile("workspace", "workspace", Some("workspace-1"));

        database.save_network_profile(&global).unwrap();
        database.save_network_profile(&workspace).unwrap();

        assert_eq!(
            database
                .find_effective_network_profile(Some("workspace-1"))
                .unwrap()
                .unwrap()
                .id,
            "workspace"
        );
        assert_eq!(
            database
                .find_effective_network_profile(Some("workspace-2"))
                .unwrap()
                .unwrap()
                .id,
            "global"
        );
        assert_eq!(database.list_network_profiles().unwrap().len(), 2);
    }

    #[test]
    fn saves_isolated_account_profiles_and_keeps_one_default_per_agent() {
        let database = WorkspaceDatabase {
            connection: Mutex::new(Connection::open_in_memory().unwrap()),
        };
        database
            .connection
            .lock()
            .unwrap()
            .execute_batch(&format!(
                "{INITIAL_MIGRATION}\n{AGENT_MIGRATION}\n{NETWORK_MIGRATION}\n{ACCOUNT_MIGRATION}"
            ))
            .unwrap();
        let first = AccountProfile {
            id: "claude-one".into(),
            name: "Claude One".into(),
            agent_type: "claude".into(),
            login_method: crate::config::AccountLoginMethod::Console,
            config_dir: Some("C:\\accounts\\claude-one".into()),
            is_default: true,
            is_system: false,
            authenticated: false,
            diagnostic: String::new(),
        };
        let second = AccountProfile {
            id: "claude-two".into(),
            name: "Claude Two".into(),
            config_dir: Some("C:\\accounts\\claude-two".into()),
            ..first.clone()
        };

        database.save_account_profile(&first).unwrap();
        database.save_account_profile(&second).unwrap();

        let profiles = database.list_account_profiles().unwrap();
        assert!(profiles
            .iter()
            .filter(|profile| profile.id == first.id || profile.id == second.id)
            .all(|profile| profile.login_method == crate::config::AccountLoginMethod::Console));
        assert!(profiles
            .iter()
            .any(|profile| profile.id == second.id && profile.is_default));
        assert!(profiles
            .iter()
            .any(|profile| profile.id == first.id && !profile.is_default));
        assert_eq!(
            database
                .find_account_profile(&second.id)
                .unwrap()
                .unwrap()
                .config_dir,
            second.config_dir
        );
        let mut updated = second.clone();
        updated.login_method = crate::config::AccountLoginMethod::Sso;
        database.save_account_profile(&updated).unwrap();
        assert_eq!(
            database
                .find_account_profile(&second.id)
                .unwrap()
                .unwrap()
                .login_method,
            crate::config::AccountLoginMethod::Sso
        );
    }

    #[test]
    fn migrates_existing_accounts_to_browser_login_without_changing_their_identity() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE account_profiles (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, agent_type TEXT NOT NULL,
            config_dir TEXT, is_default INTEGER NOT NULL, is_system INTEGER NOT NULL,
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        INSERT INTO account_profiles VALUES ('legacy', 'Original', 'codex', 'C:/isolated', 1, 0, 1, 1);").unwrap();
        run_account_login_migration(&connection).unwrap();
        run_account_login_migration(&connection).unwrap();
        let database = WorkspaceDatabase {
            connection: Mutex::new(connection),
        };
        let mut profile = database.find_account_profile("legacy").unwrap().unwrap();
        assert_eq!(
            profile.login_method,
            crate::config::AccountLoginMethod::Browser
        );
        assert_eq!(profile.config_dir.as_deref(), Some("C:/isolated"));
        assert!(profile.is_default);
        profile.login_method = crate::config::AccountLoginMethod::DeviceCode;
        database.save_account_profile(&profile).unwrap();
        assert_eq!(
            database
                .find_account_profile("legacy")
                .unwrap()
                .unwrap()
                .login_method,
            crate::config::AccountLoginMethod::DeviceCode
        );
    }

    #[test]
    fn migrates_multi_agent_accounts_and_restores_system_default_on_delete() {
        let database = WorkspaceDatabase::open(PathBuf::from(":memory:")).unwrap();
        let profiles = database.list_account_profiles().unwrap();
        for expected_id in [
            "claude-system",
            "codex-system",
            "opencode-system",
            "pi-system",
            "grok-system",
        ] {
            assert!(
                profiles.iter().any(|p| p.id == expected_id && p.is_system && p.is_default),
                "missing seeded system account {expected_id}"
            );
        }

        let work_grok = AccountProfile {
            id: "grok-work".into(),
            name: "Grok Work".into(),
            agent_type: "grok".into(),
            login_method: crate::config::AccountLoginMethod::DeviceCode,
            config_dir: Some("C:/isolated/grok-work".into()),
            is_default: true,
            is_system: false,
            authenticated: false,
            diagnostic: String::new(),
        };
        database.save_account_profile(&work_grok).unwrap();
        assert!(!database.find_account_profile("grok-system").unwrap().unwrap().is_default);
        assert!(database.find_account_profile("grok-work").unwrap().unwrap().is_default);

        database.delete_account_profile("grok-work").unwrap();
        assert!(database.find_account_profile("grok-work").unwrap().is_none());
        assert!(database.find_account_profile("grok-system").unwrap().unwrap().is_default);
    }

    fn test_network_profile(id: &str, scope: &str, workspace_id: Option<&str>) -> NetworkProfile {
        NetworkProfile {
            id: id.into(),
            name: id.into(),
            scope: scope.into(),
            workspace_id: workspace_id.map(str::to_owned),
            enabled: true,
            is_default: true,
            http_proxy: None,
            https_proxy: Some("http://127.0.0.1:8080".into()),
            all_proxy: None,
            no_proxy: Some("localhost".into()),
            npm_registry: Some("https://registry.npmjs.org/".into()),
            npm_proxy: None,
            npm_https_proxy: None,
            npm_strict_ssl: true,
            npm_ca_path: None,
            proxy_username: None,
            credential_target: None,
            has_credential: false,
        }
    }
}
