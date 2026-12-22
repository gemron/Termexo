use std::sync::Arc;

use tauri::State;

use crate::remote_hosts::{
    ProbeOutcome, ProbeRemoteHostRequest, RemoteHostManager, RemoteHostsSnapshot,
    SaveRemoteHostRequest,
};

#[tauri::command]
pub async fn list_remote_hosts(
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    Ok(manager.snapshot().await)
}

#[tauri::command]
pub async fn save_remote_host(
    request: SaveRemoteHostRequest,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    manager.save_host(request).await
}

#[tauri::command]
pub async fn delete_remote_host(
    host_id: String,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    manager.delete_host(&host_id).await
}

#[tauri::command]
pub async fn reorder_remote_hosts(
    host_ids: Vec<String>,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    manager.reorder_hosts(host_ids).await
}

#[tauri::command]
pub async fn probe_remote_host(
    request: ProbeRemoteHostRequest,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<ProbeOutcome, String> {
    manager.probe_host(request).await
}

#[tauri::command]
pub async fn refresh_remote_hosts(
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    Ok(manager.refresh_all().await)
}

#[tauri::command]
pub async fn trust_remote_host_certificate(
    window: tauri::WebviewWindow,
    host_id: String,
    url: String,
    fingerprint: String,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    if window.label() != "main" {
        return Err("仅本机主窗口可以信任主机证书。".into());
    }
    manager
        .trust_certificate(&host_id, &url, &fingerprint)
        .await
}

#[tauri::command]
pub async fn remote_agent_target(
    host_id: String,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<crate::remote_hosts::transfer::AgentTarget, String> {
    manager.agent_target(&host_id).await
}

#[tauri::command]
pub async fn install_remote_agent(
    window: tauri::WebviewWindow,
    request: crate::remote_hosts::transfer::InstallRequest,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<crate::remote_hosts::transfer::Receipt, String> {
    if window.label() != "main" {
        return Err("仅本机主窗口可以发送安装包。".into());
    }
    manager.install_agent(request).await
}

#[tauri::command]
pub async fn cancel_remote_agent_install(
    host_id: String,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<(), String> {
    manager.cancel_install(&host_id).await;
    Ok(())
}

#[tauri::command]
pub async fn remote_host_setup(
    window: tauri::WebviewWindow,
    request: crate::remote_hosts::setup::Request,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<crate::remote_hosts::setup::Reply, &'static str> {
    if window.label() != "main" {
        return Err("desktop");
    }
    manager.setup_server(request).await
}

#[tauri::command]
pub async fn set_remote_agent_network(
    window: tauri::WebviewWindow,
    request: crate::remote_hosts::network::NetworkRequest,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    if window.label() != "main" {
        return Err("仅本机主窗口可以更改网络共享。".into());
    }
    manager.set_network(request).await
}

#[tauri::command]
pub async fn open_remote_host(
    host_id: String,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    manager.open_host(&host_id).await
}

#[tauri::command]
pub async fn close_remote_host(
    host_id: String,
    manager: State<'_, Arc<RemoteHostManager>>,
) -> Result<RemoteHostsSnapshot, String> {
    manager.close_host(&host_id).await
}
