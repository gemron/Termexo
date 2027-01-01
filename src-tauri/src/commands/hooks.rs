use std::sync::Arc;

use crate::runtime::AppHandle;
#[cfg(feature = "desktop")]
use tauri::Manager;

use crate::database::WorkspaceDatabase;
use crate::hooks::{AgentEvent, ClaudeRuntimeSettings, HookEventStore};
use crate::remote::{broadcast_event, RemoteEventHub, EVENT_AGENT_EVENTS};

/// The UI keeps this many recent events, so a batch never needs to carry more than that.
const BROADCAST_LIMIT: usize = 250;

#[crate::runtime::command]
pub async fn prepare_claude_runtime(
    terminal_id: String,
    app: AppHandle,
) -> Result<ClaudeRuntimeSettings, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<HookEventStore>()
            .prepare_claude_runtime(&terminal_id)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Drains the hook spool into the database and announces the new batch.
///
/// Shared by both the async command and the background email worker so every caller stays off
/// Tokio's core async executor threads.
pub(crate) fn sync_agent_events_blocking(app: &AppHandle) -> Result<Vec<AgentEvent>, String> {
    let hooks = app.state::<HookEventStore>();
    let database = app.state::<WorkspaceDatabase>();
    let events = app.state::<Arc<RemoteEventHub>>();
    let batch = hooks.read_new_events().map_err(|error| error.to_string())?;
    database
        .save_agent_events(&batch)
        .map_err(|error| error.to_string())?;
    // Only once the batch is in the database is the spool safe to throw away.
    hooks
        .compact_spool_once()
        .map_err(|error| error.to_string())?;
    // The first drain after an upgrade can return every event the old spool held — tens of
    // thousands, all already in the database. The UI keeps only the newest few hundred, so that
    // is all it is sent, and all this call returns.
    let recent = batch[batch.len().saturating_sub(BROADCAST_LIMIT)..].to_vec();
    if !recent.is_empty() {
        events
            .email
            .observe(Some(app), |tracker| tracker.hooks(&recent));
        broadcast_event(app, &events, EVENT_AGENT_EVENTS, &recent);
    }
    Ok(recent)
}

/// Drains the hook spool into the database and announces the new batch.
///
/// The spool is consumed from a byte cursor, so whichever client polls first would otherwise be
/// the only one to see a batch. Broadcasting it lets every client derive terminal state from the
/// same events regardless of who triggered the sync.
#[crate::runtime::command]
pub async fn sync_agent_events(app: AppHandle) -> Result<Vec<AgentEvent>, String> {
    crate::runtime::async_runtime::spawn_blocking(move || sync_agent_events_blocking(&app))
        .await
        .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn list_agent_events(
    terminal_id: Option<String>,
    app: AppHandle,
) -> Result<Vec<AgentEvent>, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<WorkspaceDatabase>()
            .list_agent_events(terminal_id.as_deref())
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}
