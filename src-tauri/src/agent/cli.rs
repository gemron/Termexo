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
    use super::advertises_prompt_argument;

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
