//! Secondary panes load only the bundled frontend. All PTYs belong to the main app.
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

#[tauri::command]
pub async fn open_workbench_window(window: WebviewWindow, id: String) -> Result<(), String> {
    if window.label() != "main" || !valid_id(&id) {
        return Err("Invalid workbench window".into());
    }
    let app = window.app_handle().clone();
    let label = format!("pane-{id}");
    let url = format!("index.html#pane={id}");
    let pane = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title("Termexo")
        .on_document_title_changed(|window, title| {
            if title.ends_with(" · Termexo") {
                let _ = window.set_title(&title);
            }
        })
        .inner_size(980.0, 720.0)
        .min_inner_size(360.0, 300.0)
        .disable_drag_drop_handler()
        .build()
        .map_err(|error| error.to_string())?;
    crate::webview::install_crash_recovery(&pane);
    pane.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            app.state::<crate::pty::PtyManager>()
                .remove_viewer(&label, &app);
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn focus_main_workbench(window: WebviewWindow) -> Result<(), String> {
    if !window.label().strip_prefix("pane-").is_some_and(valid_id) {
        return Err("Not a workbench pane".into());
    }
    let main = window
        .app_handle()
        .get_webview_window("main")
        .ok_or("Main window is closed")?;
    main.show()
        .and_then(|_| main.unminimize())
        .and_then(|_| main.set_focus())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_fixed_length_opaque_pane_ids() {
        assert!(valid_id("0123456789abcdef0123456789abcdef"));
        for invalid in [
            "",
            "main",
            "../index.html",
            "#pane=x",
            "0123456789abcdef0123456789abcde/",
        ] {
            assert!(!valid_id(invalid));
        }
    }
}
