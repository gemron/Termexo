use std::collections::HashMap;
use std::sync::Arc;

use crate::runtime::{AppHandle, State};

use crate::cli::{
    self, CliOperationManager, CliOperationPlan, CliOperationRequest, CliOperationResult,
    CliOutputCallback,
};
use crate::config::CredentialStore;
use crate::database::WorkspaceDatabase;
use crate::network;
use crate::remote::{broadcast_event, RemoteEventHub, EVENT_CLI_OPERATION_OUTPUT};

#[crate::runtime::command]
pub async fn preview_cli_operation(
    request: CliOperationRequest,
    database: State<'_, WorkspaceDatabase>,
) -> Result<CliOperationPlan, String> {
    let network_profile = database
        .find_effective_network_profile(request.workspace_id.as_deref())
        .map_err(|error| error.to_string())?;
    crate::runtime::async_runtime::spawn_blocking(move || {
        cli::build_operation_plan(&request, network_profile.as_ref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn execute_cli_operation(
    request: CliOperationRequest,
    app: AppHandle,
    events: State<'_, Arc<RemoteEventHub>>,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    manager: State<'_, CliOperationManager>,
) -> Result<CliOperationResult, String> {
    if !request.confirmed {
        return Err("执行安装或升级前必须明确确认。".into());
    }
    if !manager.try_begin() {
        return Err("已有 CLI 安装或升级任务正在运行，请等待完成或手动停止。".into());
    }

    let cancel = manager.cancel_flag();
    let hub = Arc::clone(events.inner());
    let output_callback: CliOutputCallback = Arc::new(move |event| {
        broadcast_event(&app, &hub, EVENT_CLI_OPERATION_OUTPUT, &event);
    });

    let result = match prepare_operation(&request, &database, &credentials) {
        Ok((plan, environment)) => crate::runtime::async_runtime::spawn_blocking(move || {
            cli::execute_operation(plan, environment, cancel, Some(output_callback))
        })
        .await
        .unwrap_or_else(|error| Err(error.to_string())),
        Err(error) => Err(error),
    };
    manager.finish();
    result
}

#[crate::runtime::command]
pub async fn cancel_cli_operation(manager: State<'_, CliOperationManager>) -> Result<bool, String> {
    Ok(manager.request_cancel())
}

fn prepare_operation(
    request: &CliOperationRequest,
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
) -> Result<(CliOperationPlan, HashMap<String, String>), String> {
    let network_profile = database
        .find_effective_network_profile(request.workspace_id.as_deref())
        .map_err(|error| error.to_string())?;
    let password = network_profile
        .as_ref()
        .and_then(|profile| profile.credential_target.as_deref())
        .map(|target| credentials.get(target))
        .transpose()
        .map_err(|error| error.to_string())?;
    let environment = match network_profile.as_ref() {
        Some(profile) => network::profile_environment(profile, password.as_deref())?,
        None => HashMap::new(),
    };
    let plan = cli::build_operation_plan(request, network_profile.as_ref())?;
    Ok((plan, environment))
}
