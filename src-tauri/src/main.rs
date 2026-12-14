#![cfg_attr(
    all(feature = "desktop", not(debug_assertions)),
    windows_subsystem = "windows"
)]

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--version" | "-v" | "version") => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            return;
        }
        #[cfg(feature = "desktop")]
        Some("mcp-proxy") => {
            if let Err(error) = termexo_lib::run_mcp_proxy_from_cli() {
                eprintln!("{error}");
                std::process::exit(1);
            }
            return;
        }
        Some("hook-event") => {
            if let Err(error) = termexo_lib::capture_hook_event_from_cli() {
                eprintln!("{error}");
                std::process::exit(1);
            }
            return;
        }
        Some("codex-notify") => {
            if let Err(error) = termexo_lib::capture_codex_notification_from_cli() {
                eprintln!("{error}");
                std::process::exit(1);
            }
            return;
        }
        Some("agy-status") => {
            if let Err(error) = termexo_lib::capture_antigravity_status_from_cli() {
                eprintln!("{error}");
                std::process::exit(1);
            }
            return;
        }
        Some("codex-hook-event") => {
            if let Err(error) = termexo_lib::capture_codex_hook_event_from_cli() {
                eprintln!("{error}");
                std::process::exit(1);
            }
            return;
        }
        Some("claude-status") => {
            // A status line that fails would print its error into Claude Code's footer.
            let _ = termexo_lib::capture_claude_status_from_cli();
            return;
        }
        Some("grok-hook") => {
            if let Err(error) = termexo_lib::capture_grok_hook_event_from_cli() {
                eprintln!("{error}");
                std::process::exit(1);
            }
            return;
        }
        Some("kimi-hook") => {
            if let Err(error) = termexo_lib::capture_kimi_hook_event_from_cli() {
                eprintln!("{error}");
                std::process::exit(1);
            }
            return;
        }
        _ => {}
    }

    termexo_lib::run();
}
