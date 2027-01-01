use crate::runtime::AppHandle;
use serde::Deserialize;
#[cfg(feature = "desktop")]
use tauri::Manager;

use crate::database::WorkspaceDatabase;
use std::path::Path;

use crate::git::watch::RepositoryWatcher;
use crate::git::{
    BranchComparison, CommitDetails, HistoryCursor, RepositoryDiff, RepositoryHistory,
    RepositoryManager, RepositoryOverview, RepositoryTarget, RevisionRange,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryTargetRequest {
    workspace_id: String,
    #[serde(default)]
    terminal_id: String,
    #[serde(default)]
    runtime_revision: u64,
    directory: Option<String>,
}

impl From<RepositoryTargetRequest> for RepositoryTarget {
    fn from(value: RepositoryTargetRequest) -> Self {
        Self {
            workspace_id: value.workspace_id,
            terminal_id: value.terminal_id,
            runtime_revision: value.runtime_revision,
            directory: value.directory,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryOverviewRequest {
    target: RepositoryTargetRequest,
    selected_path: Option<String>,
    commit_limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryDiffRequest {
    target: RepositoryTargetRequest,
    path: String,
}

#[crate::runtime::command]
pub async fn get_repository_overview(
    request: RepositoryOverviewRequest,
    app: AppHandle,
) -> Result<RepositoryOverview, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        let target: RepositoryTarget = request.target.into();
        let mut overview = app.state::<RepositoryManager>().overview(
            &target,
            &app.state::<WorkspaceDatabase>(),
            request.commit_limit,
        )?;
        overview.mark_selected_file(request.selected_path.as_deref());
        // Only terminal watches have a matching close event. Folder views poll while visible.
        if overview.available && target.directory.is_none() {
            overview.watched = app
                .state::<RepositoryWatcher>()
                .watch(Path::new(&overview.root), &target.terminal_id);
        }
        Ok(overview)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryHistoryRequest {
    target: RepositoryTargetRequest,
    branch: Option<String>,
    cursor: Option<HistoryCursor>,
    commit_limit: Option<usize>,
}

#[crate::runtime::command]
pub async fn get_repository_history(
    request: RepositoryHistoryRequest,
    app: AppHandle,
) -> Result<RepositoryHistory, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<RepositoryManager>().history(
            &request.target.into(),
            &app.state::<WorkspaceDatabase>(),
            request.branch.as_deref(),
            request.cursor.as_ref(),
            request.commit_limit,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn get_repository_diff(
    request: RepositoryDiffRequest,
    app: AppHandle,
) -> Result<RepositoryDiff, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<RepositoryManager>().diff(
            &request.target.into(),
            &app.state::<WorkspaceDatabase>(),
            request.path.trim(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetailsRequest {
    target: RepositoryTargetRequest,
    oid: String,
}

#[crate::runtime::command]
pub async fn get_repository_commit(
    request: CommitDetailsRequest,
    app: AppHandle,
) -> Result<CommitDetails, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<RepositoryManager>().commit_details(
            &request.target.into(),
            &app.state::<WorkspaceDatabase>(),
            &request.oid,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchComparisonRequest {
    target: RepositoryTargetRequest,
    base: String,
    head: String,
}

#[crate::runtime::command]
pub async fn compare_repository_branches(
    request: BranchComparisonRequest,
    app: AppHandle,
) -> Result<BranchComparison, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<RepositoryManager>().compare_branches(
            &request.target.into(),
            &app.state::<WorkspaceDatabase>(),
            &request.base,
            &request.head,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionDiffRequest {
    target: RepositoryTargetRequest,
    range: RevisionRange,
    path: String,
    old_path: Option<String>,
}

#[crate::runtime::command]
pub async fn get_repository_revision_diff(
    request: RevisionDiffRequest,
    app: AppHandle,
) -> Result<RepositoryDiff, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        app.state::<RepositoryManager>().revision_diff(
            &request.target.into(),
            &app.state::<WorkspaceDatabase>(),
            &request.range,
            &request.path,
            request.old_path.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
