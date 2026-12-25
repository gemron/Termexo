use std::sync::Arc;

use crate::runtime::State;

use crate::remote::development_preview::{self, PreviewResource};
use crate::remote::qr;
#[cfg(feature = "desktop")]
use crate::remote::{settings::RemoteAccessSettings, RelayEnrollRequest};
use crate::remote::{QrCodeImage, RemoteAccessManager, RemoteAccessStatus};

#[crate::runtime::command]
pub async fn get_remote_access_status(
    manager: State<'_, Arc<RemoteAccessManager>>,
) -> Result<RemoteAccessStatus, String> {
    Ok(manager.status().await)
}

#[crate::runtime::command]
pub async fn read_development_preview(
    manager: State<'_, Arc<RemoteAccessManager>>,
    port: u16,
    path: String,
) -> Result<PreviewResource, String> {
    if !manager.preview_enabled(port).await {
        return Err("preview.denied".into());
    }
    let result = development_preview::read(port, &path).await?;
    // Revocation during a slow request also discards the response.
    if !manager.preview_enabled(port).await {
        return Err("preview.denied".into());
    }
    Ok(result)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn update_remote_access_settings(
    settings: RemoteAccessSettings,
    manager: State<'_, Arc<RemoteAccessManager>>,
) -> Result<RemoteAccessStatus, String> {
    manager.update_settings(settings).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn regenerate_remote_access_token(
    manager: State<'_, Arc<RemoteAccessManager>>,
) -> Result<RemoteAccessStatus, String> {
    manager.regenerate_token().await
}

/// Trades an enrollment code or an account password for a device credential and brings the
/// tunnel up. Nothing is written when the relay refuses the request.
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn enroll_relay_device(
    request: RelayEnrollRequest,
    manager: State<'_, Arc<RemoteAccessManager>>,
) -> Result<RemoteAccessStatus, String> {
    manager.enroll_relay_device(request).await
}

/// Leaves the relay: the tunnel closes and the device credential is forgotten.
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn disconnect_relay(
    manager: State<'_, Arc<RemoteAccessManager>>,
) -> Result<RemoteAccessStatus, String> {
    manager.disconnect_relay().await
}

/// Encodes an access URL as an SVG path so the panel can draw it without `innerHTML`.
#[crate::runtime::command(async)]
pub fn render_remote_access_qr(url: String) -> Result<QrCodeImage, String> {
    qr::render(&url)
}
