use crate::platform::shell_quote;
use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::process::hidden_command;

pub(super) fn command_paths(command: &str) -> Vec<PathBuf> {
    #[cfg(windows)]
    let mut paths = env::current_dir()
        .ok()
        .map(|directory| vec![directory.join(command)])
        .unwrap_or_default();
    #[cfg(not(windows))]
    let mut paths = Vec::new();
    if let Some(managed) = crate::agent_transfer::managed_executable(command) {
        paths.insert(0, managed);
    }
    if let Some(search_path) = env::var_os("PATH") {
        paths.extend(paths_from_search(
            command,
            &search_path,
            env::current_dir().ok().as_deref(),
        ));
    }
    paths
}

fn paths_from_search(command: &str, search: &std::ffi::OsStr, cwd: Option<&Path>) -> Vec<PathBuf> {
    env::split_paths(search)
        .filter_map(|directory| {
            let directory = if directory.is_absolute() {
                directory
            } else {
                cwd?.join(directory)
            };
            Some(directory.join(command))
        })
        .collect()
}

/// Windows npm shims need cmd.exe even for read-only version queries.
pub(super) fn query_command(executable: &Path) -> Command {
    #[cfg(windows)]
    if executable
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("cmd"))
    {
        let mut command = hidden_command("cmd.exe");
        command.args(["/d", "/c", "call"]).arg(executable);
        return command;
    }
    hidden_command(executable)
}

pub(crate) fn supports_permission(spec: &super::AgentLaunchSpec, permission: &'static str) -> bool {
    verify_permission(spec, Some(permission)).is_ok()
}

/// Only probe explicit choices. An older CLI must not silently ignore a permission
/// option or start a different mode. Use the same executable as the eventual PTY.
pub(crate) fn verify_permission(
    spec: &super::AgentLaunchSpec,
    permission: Option<&'static str>,
) -> Result<(), String> {
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};
    use std::time::{Duration, Instant, SystemTime};

    let Some(permission) = permission else {
        return Ok(());
    };
    let executable = Path::new(&spec.executable_path);
    let name = executable.file_name().unwrap_or_default().to_string_lossy();
    // A restore can prepare many terminals for the same CLI. Cache only positive
    // answers briefly, since an npm shim can stay unchanged across upgrades.
    type Key = (PathBuf, &'static str, Option<SystemTime>);
    static VERIFIED: LazyLock<Mutex<HashMap<Key, Instant>>> = LazyLock::new(Default::default);
    let key = (
        executable.to_owned(),
        permission,
        executable.metadata().and_then(|m| m.modified()).ok(),
    );
    if let Ok(mut recent) = VERIFIED.lock() {
        recent.retain(|_, at| at.elapsed() < Duration::from_secs(30));
        if recent.contains_key(&key) {
            return Ok(());
        }
    }
    let mut command = query_command(executable);
    command
        .arg("--help")
        .env("NO_COLOR", "1")
        .env("COLUMNS", "180")
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    let output = crate::process::run_with_timeout(&mut command, Duration::from_secs(8))
        .ok()
        .filter(|output| output.status.success())
        .ok_or_else(|| {
            format!("无法读取 {name} --help，未启动。请检查 CLI 后重试，或使用默认权限。")
        })?;
    if ![&output.stdout, &output.stderr]
        .iter()
        .any(|bytes| advertises_permission(&String::from_utf8_lossy(bytes), permission))
    {
        return Err(format!(
            "{name} 未声明支持 {permission}，未启动。请更新 CLI 或选择其他权限模式。"
        ));
    }
    if let Ok(mut recent) = VERIFIED.lock() {
        recent.insert(key, Instant::now());
    }
    Ok(())
}

fn advertises_permission(help: &str, permission: &str) -> bool {
    let (flag, mode) = permission.split_once(' ').unwrap_or((permission, ""));
    let mut matching = false;
    for line in help.lines() {
        let mut fields = line
            .trim_start_matches([' ', '\t', '│', '┃', '|'])
            .split_whitespace();
        let first = fields.next().unwrap_or_default();
        let option = if first.starts_with("--") {
            first
        } else if first.starts_with('-') && first.ends_with(',') {
            fields.next().unwrap_or_default()
        } else {
            first
        };
        if option.starts_with("--") {
            matching = option.split(['=', ',']).next() == Some(flag);
        }
        if matching
            && (mode.is_empty()
                || line
                    .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
                    .any(|word| word == mode))
        {
            return true;
        }
    }
    false
}

/// A bounded help probe keeps older releases on the existing PTY input path.
pub(crate) fn native_prompt_supported(
    executable: &Path,
    help_arguments: &[&str],
    prompt_argument: &str,
    prompt_arguments: &str,
) -> bool {
    // Windows PowerShell's legacy native argument handling may drop quotes, and batch shims
    // reparse the command through cmd.exe. Keep the existing PTY route for both cases.
    #[cfg(windows)]
    if executable.extension().is_some_and(|extension| {
        extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
    }) || prompt_arguments.contains(['"', '‘', '’', '“', '”'])
    {
        return false;
    }
    #[cfg(not(windows))]
    let _ = prompt_arguments;

    let mut command = query_command(executable);
    command.args(help_arguments).arg("--help");
    if prompt_argument == "--prompt-interactive" {
        command.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    }
    crate::process::run_with_timeout(&mut command, std::time::Duration::from_secs(3))
        .ok()
        .is_some_and(|output| {
            output.status.success()
                && [&output.stdout, &output.stderr].into_iter().any(|bytes| {
                    advertises_prompt_argument(&String::from_utf8_lossy(bytes), prompt_argument)
                })
        })
}

fn advertises_prompt_argument(help: &str, argument: &str) -> bool {
    if argument.starts_with("--") {
        return help.lines().any(|line| {
            let mut fields = line.split_whitespace();
            let first = fields.next().unwrap_or_default();
            let long_option = if first.starts_with("--") {
                first
            } else if first.starts_with('-') && first.ends_with(',') {
                fields.next().unwrap_or_default()
            } else {
                return false;
            };
            long_option.split('=').next() == Some(argument)
        });
    }
    help.lines().any(|line| {
        let (prefix, usage) = line.trim().split_once(':').unwrap_or_default();
        prefix.eq_ignore_ascii_case("usage")
            && usage
                .split_whitespace()
                .any(|token| token.eq_ignore_ascii_case(argument))
    })
}

#[cfg(test)]
mod prompt_capability_tests {
    use super::{advertises_permission, advertises_prompt_argument};

    #[test]
    fn permission_options_are_exact_and_modes_belong_to_their_own_flag() {
        let help = "  --permission-mode <mode>  (choices: \"acceptEdits\",\n   \"dontAsk\", \"manual\")\n  --color <mode> auto";
        assert!(advertises_permission(help, "--permission-mode acceptEdits"));
        assert!(advertises_permission(help, "--permission-mode dontAsk"));
        assert!(!advertises_permission(help, "--permission-mode auto"));
        assert!(!advertises_permission(
            "  --auto-approve\n  --model TEXT   try --auto",
            "--auto"
        ));
        assert!(advertises_permission("│  --auto   Never ask  │", "--auto"));
        assert!(advertises_permission(
            "  -a, --always-approve",
            "--always-approve"
        ));
        assert!(advertises_permission(
            "  --approve, -a   Trust project-local files",
            "--approve"
        ));
        assert!(advertises_permission(
            "  --no-approve, -na   Ignore project-local files",
            "--no-approve"
        ));
        assert!(!advertises_permission(
            "--allow-dangerously-skip-permissions",
            "--dangerously-skip-permissions"
        ));
    }

    #[test]
    #[ignore = "reads the installed CLIs' --version and --help, without starting sessions"]
    fn installed_permission_flags() {
        use crate::agent::*;
        for (installation, flags) in [
            (
                ClaudeCodeAdapter::new().detect().unwrap(),
                &[
                    ClaudePermissionMode::Manual.argument(),
                    ClaudePermissionMode::Auto.argument(),
                    ClaudePermissionMode::AcceptEdits.argument(),
                    ClaudePermissionMode::DontAsk.argument(),
                    ClaudePermissionMode::BypassPermissions.argument(),
                ][..],
            ),
            (
                CodexCliAdapter::new().detect().unwrap(),
                &[CODEX_MANUAL_APPROVAL, CODEX_AUTO_CONFIRM, CODEX_FULL_APPROVAL][..],
            ),
            (
                OpenCodeAdapter::new().detect().unwrap(),
                &[OPENCODE_AUTO_CONFIRM][..],
            ),
            (
                KimiAdapter::new().detect().unwrap(),
                &[KIMI_YOLO_MODE, KIMI_AUTO_CONFIRM][..],
            ),
            (
                AntigravityAdapter::new().detect().unwrap(),
                &[ANTIGRAVITY_AUTO_MODE, ANTIGRAVITY_AUTO_CONFIRM][..],
            ),
            (
                GrokBuildAdapter::new().detect().unwrap(),
                &[GROK_MANUAL_MODE, GROK_AUTO_MODE, GROK_AUTO_CONFIRM][..],
            ),
            (PiAdapter::new().detect().unwrap(), &[][..]),
            (AmpAdapter::new().detect().unwrap(), &[][..]),
        ] {
            let Some(executable_path) = installation.executable_path else {
                println!("{} not installed", installation.agent_type);
                continue;
            };
            let spec = AgentLaunchSpec {
                executable_path,
                command: String::new(),
                base_command: None,
                initial_prompt_handled: false,
            };
            for flag in flags {
                verify_permission(&spec, Some(flag)).unwrap();
            }
            println!("{} checked {flags:?}", installation.agent_type);
        }
    }

    #[test]
    fn requires_the_exact_interactive_argument_in_help() {
        assert!(advertises_prompt_argument(
            "Usage: codex [OPTIONS] [PROMPT]",
            "[prompt]"
        ));
        assert!(!advertises_prompt_argument(
            "Usage: codex [OPTIONS]\n  --prompt-file FILE",
            "[prompt]"
        ));
        assert!(advertises_prompt_argument(
            "  -i, --prompt-interactive TEXT",
            "--prompt-interactive"
        ));
        assert!(advertises_prompt_argument("  --prompt=TEXT", "--prompt"));
        assert!(!advertises_prompt_argument(
            "  --prompt-interactive TEXT",
            "--prompt"
        ));
        assert!(!advertises_prompt_argument(
            "  --print TEXT  Alias for --prompt",
            "--prompt"
        ));
    }
}

pub(super) fn append_option(command: &mut String, flag: &str, value: Option<&str>) {
    if let Some(value) = value.filter(|value| !value.trim().is_empty()) {
        command.push(' ');
        command.push_str(flag);
        command.push(' ');
        command.push_str(&shell_quote(value));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn path_search_follows_bash_order_and_skips_non_executable_files() {
        let root = env::temp_dir().join(format!("termexo-path-search-{}", std::process::id()));
        let first = root.join("first");
        let second = root.join("second");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        for directory in [&first, &second] {
            std::fs::write(directory.join("agent"), "#!/bin/sh\n").unwrap();
        }
        std::fs::set_permissions(second.join("agent"), std::fs::Permissions::from_mode(0o755))
            .unwrap();
        let search = env::join_paths([&first, &second]).unwrap();
        let found = paths_from_search("agent", &search, Some(&root))
            .into_iter()
            .find(|path| crate::platform::is_executable_file(path));
        assert_eq!(found, Some(second.join("agent")));
        let relative = paths_from_search("agent", std::ffi::OsStr::new("tools:/bin"), Some(&root));
        assert_eq!(
            relative,
            vec![root.join("tools/agent"), PathBuf::from("/bin/agent")]
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
