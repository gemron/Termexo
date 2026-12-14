//! Host-specific pieces of the shared command layer.
#[cfg(feature = "desktop")]
pub use tauri::{async_runtime, command, is_dev, AppHandle, State};

#[cfg(not(feature = "desktop"))]
pub use crate::headless::runtime::*;

pub struct Asset {
    pub bytes: Vec<u8>,
    pub mime_type: String,
}

#[cfg(feature = "desktop")]
pub fn asset(app: &AppHandle, path: &str) -> Option<Asset> {
    let asset = app.asset_resolver().get(format!("/{path}"))?;
    Some(Asset {
        bytes: asset.bytes,
        mime_type: asset.mime_type,
    })
}

#[cfg(feature = "desktop")]
pub fn version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

pub fn emit_local<T: serde::Serialize + Clone>(_app: &AppHandle, _name: &str, _payload: &T) {
    #[cfg(feature = "desktop")]
    {
        use tauri::Emitter;
        if let Err(error) = _app.emit(_name, _payload) {
            tracing::warn!(name = %_name, %error, "无法向桌面窗口派发事件");
        }
    }
}
