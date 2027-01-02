use std::sync::Arc;

use crate::runtime::AppHandle;
use serde::Serialize;
#[cfg(feature = "desktop")]
use tauri::Manager;

use crate::database::{Workspace, WorkspaceDatabase};
use crate::pty::PtyManager;
use crate::remote::{
    broadcast_event, RemoteEventHub, EVENT_WORKSPACE_CHANGED, EVENT_WORKSPACE_DELETED,
};

/// Announces a saved workspace to every other client.
///
/// `originId` is the client that made the change; it echoes back so the sender can ignore its own
/// write instead of re-applying it over newer local edits.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceChangedEvent {
    workspace: Workspace,
    origin_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceDeletedEvent {
    workspace_id: String,
    origin_id: Option<String>,
}

#[crate::runtime::command]
pub async fn list_workspaces(app: AppHandle) -> Result<Vec<Workspace>, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<WorkspaceDatabase>()
            .list()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn save_workspace(
    workspace: Workspace,
    origin_id: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        let live = app
            .state::<PtyManager>()
            .live_terminals()
            .map_err(|error| error.to_string())?
            .into_iter()
            .map(|terminal| (terminal.terminal_id, terminal.runtime_revision))
            .collect();
        let workspace = app
            .state::<WorkspaceDatabase>()
            .save_reconciled(workspace, &live)
            .map_err(|error| error.to_string())?;
        let events = app.state::<Arc<RemoteEventHub>>();
        events
            .email
            .observe(Some(&app), |tracker| tracker.workspace(&workspace));
        broadcast_event(
            &app,
            &events,
            EVENT_WORKSPACE_CHANGED,
            &WorkspaceChangedEvent {
                workspace,
                origin_id,
            },
        );
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn delete_workspace(
    workspace_id: String,
    origin_id: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<WorkspaceDatabase>()
            .delete_workspace(&workspace_id)
            .map_err(|error| error.to_string())?;
        let events = app.state::<Arc<RemoteEventHub>>();
        events.email.observe(None, |tracker| {
            tracker.remove(&workspace_id);
            vec![]
        });
        broadcast_event(
            &app,
            &events,
            EVENT_WORKSPACE_DELETED,
            &WorkspaceDeletedEvent {
                workspace_id,
                origin_id,
            },
        );
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}
