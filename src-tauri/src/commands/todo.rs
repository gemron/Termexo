use std::collections::HashSet;
use std::sync::Arc;
#[cfg(feature = "desktop")]
use std::{fs, path::Path};

use crate::database::todo::{BoardWrite, Claim, Delivery, OpenDelivery};
use crate::runtime::{AppHandle, State};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::database::WorkspaceDatabase;
use crate::remote::{broadcast_event, RemoteEventHub, EVENT_TODO_SNAPSHOT_CHANGED};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TodoSnapshotChangedEvent {
    workspace_id: String,
    snapshot: Option<Value>,
    origin_id: Option<String>,
    revision: Option<i64>,
}

#[crate::runtime::command(async)]
pub fn list_todo_snapshots(
    database: State<'_, WorkspaceDatabase>,
    allow_partial: Option<bool>,
    with_revision: Option<bool>,
) -> Result<Vec<Value>, String> {
    database
        .todo_boards(
            allow_partial.unwrap_or(false),
            with_revision.unwrap_or(false),
        )
        .map_err(|error| error.to_string())
}

fn validate_board(snapshot: &Value) -> Result<&str, String> {
    let workspace_id = snapshot
        .get("workspaceId")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())
        .ok_or("Task snapshot is missing a workspace ID")?;
    if snapshot.get("version").and_then(Value::as_u64) != Some(1)
        || !snapshot.get("projects").is_some_and(Value::is_array)
        || !snapshot.get("tasks").is_some_and(Value::is_array)
    {
        return Err("Task snapshot has an unsupported format".into());
    }
    let mut project_ids = HashSet::new();
    for project in snapshot["projects"].as_array().unwrap() {
        let id = project.get("id").and_then(Value::as_str).unwrap_or("");
        if id.trim().is_empty()
            || !project_ids.insert(id)
            || project.get("workspaceId").and_then(Value::as_str) != Some(workspace_id)
            || !project.get("name").is_some_and(Value::is_string)
            || !project.get("path").is_some_and(Value::is_string)
        {
            return Err("Task snapshot contains an invalid project".into());
        }
    }
    for task in snapshot["tasks"].as_array().unwrap() {
        if task
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .is_empty()
            || task.get("workspaceId").and_then(Value::as_str) != Some(workspace_id)
            || !task
                .get("projectId")
                .and_then(Value::as_str)
                .is_some_and(|id| project_ids.contains(id))
            || !task.get("title").is_some_and(Value::is_string)
        {
            return Err("Task snapshot contains an invalid task".into());
        }
    }
    if serde_json::to_vec(&snapshot)
        .map_err(|error| error.to_string())?
        .len()
        > 16 * 1024 * 1024
    {
        return Err("Task snapshot exceeds the 16 MB limit".into());
    }
    Ok(workspace_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotWrite {
    snapshot: Value,
    expected_revision: Option<i64>,
}

#[crate::runtime::command(async)]
pub fn save_todo_snapshot(
    snapshot: Value,
    origin_id: Option<String>,
    expected_revision: Option<i64>,
    app: AppHandle,
    database: State<'_, WorkspaceDatabase>,
    events: State<'_, Arc<RemoteEventHub>>,
) -> Result<BoardWrite, String> {
    save_todo_boards(
        vec![SnapshotWrite {
            snapshot,
            expected_revision,
        }],
        origin_id,
        None,
        app,
        database,
        events,
    )
}

#[crate::runtime::command(async)]
pub fn save_todo_boards(
    boards: Vec<SnapshotWrite>,
    origin_id: Option<String>,
    confirmed_operation_id: Option<String>,
    app: AppHandle,
    database: State<'_, WorkspaceDatabase>,
    events: State<'_, Arc<RemoteEventHub>>,
) -> Result<BoardWrite, String> {
    let mut ids = HashSet::new();
    let mut writes = Vec::new();
    for board in &boards {
        let id = validate_board(&board.snapshot)?;
        if !ids.insert(id) {
            return Err("Duplicate workspace in task update".into());
        }
        writes.push((id, &board.snapshot, board.expected_revision));
    }
    let result = database
        .save_boards_with_confirmation(&writes, confirmed_operation_id.as_deref())
        .map_err(|error| error.to_string())?;
    if let BoardWrite::Saved { revisions } = &result {
        for ((workspace_id, snapshot, _), revision) in writes.into_iter().zip(revisions) {
            events
                .email
                .observe(Some(&app), |tracker| tracker.tasks(snapshot));
            broadcast_event(
                &app,
                &events,
                EVENT_TODO_SNAPSHOT_CHANGED,
                &TodoSnapshotChangedEvent {
                    workspace_id: workspace_id.to_owned(),
                    snapshot: Some(snapshot.clone()),
                    origin_id: origin_id.clone(),
                    revision: Some(*revision),
                },
            );
        }
    }
    Ok(result)
}

#[crate::runtime::command(async)]
pub fn claim_todo_delivery(
    database: State<'_, WorkspaceDatabase>,
    delivery: Delivery,
) -> Result<Claim, String> {
    if [
        &delivery.operation_id,
        &delivery.workspace_id,
        &delivery.task_id,
        &delivery.terminal_id,
        &delivery.content_hash,
    ]
    .iter()
    .any(|id| id.trim().is_empty() || id.len() > 512)
    {
        return Err("Invalid task delivery".into());
    }
    database
        .claim_todo_delivery(&delivery)
        .map_err(|e| e.to_string())
}

#[crate::runtime::command(async)]
pub fn settle_todo_delivery(
    database: State<'_, WorkspaceDatabase>,
    operation_id: String,
    state: String,
) -> Result<bool, String> {
    database
        .settle_todo_delivery(&operation_id, &state)
        .map_err(|e| e.to_string())
}

#[crate::runtime::command(async)]
pub fn list_open_todo_deliveries(
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<OpenDelivery>, String> {
    database
        .list_open_todo_deliveries()
        .map_err(|e| e.to_string())
}

#[crate::runtime::command(async)]
pub fn delete_todo_snapshot(
    workspace_id: String,
    origin_id: Option<String>,
    app: AppHandle,
    database: State<'_, WorkspaceDatabase>,
    events: State<'_, Arc<RemoteEventHub>>,
) -> Result<(), String> {
    database
        .delete_todo_snapshot(&workspace_id)
        .map_err(|error| error.to_string())?;
    broadcast_event(
        &app,
        &events,
        EVENT_TODO_SNAPSHOT_CHANGED,
        &TodoSnapshotChangedEvent {
            workspace_id,
            snapshot: None,
            revision: None,
            origin_id,
        },
    );
    Ok(())
}

#[cfg(feature = "desktop")]
#[tauri::command(async)]
pub fn write_todo_export(path: String, contents: String) -> Result<(), String> {
    if contents.len() > 16 * 1024 * 1024 {
        return Err("Task export exceeds the 16 MB limit".into());
    }
    let destination = Path::new(&path);
    if !destination.is_absolute()
        || destination
            .extension()
            .and_then(|extension| extension.to_str())
            != Some("json")
    {
        return Err("Choose an absolute .json file path".into());
    }
    fs::write(destination, contents)
        .map_err(|error| format!("Failed to write task export: {error}"))
}
