//! Shared helpers for the short-lived child processes Termexo shells out to.
//!
//! Every agent adapter probes its CLI for a version, and OpenCode is additionally queried for its
//! session list. All of those run while the user waits, so they must stay invisible on Windows and
//! must not be able to hang the caller.

use std::ffi::OsStr;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

static NODE_RUNTIME_DIRECTORY: OnceLock<PathBuf> = OnceLock::new();

pub fn configure_node_runtime(executable: &Path) {
    if executable.is_file() {
        if let Some(directory) = executable.parent() {
            let _ = NODE_RUNTIME_DIRECTORY.set(directory.to_path_buf());
        }
    }
}

fn runtime_path(existing: Option<&OsStr>) -> Option<std::ffi::OsString> {
    let directory = NODE_RUNTIME_DIRECTORY.get()?;
    let mut entries = vec![directory.clone()];
    if let Some(existing) = existing {
        entries.extend(std::env::split_paths(existing).filter(|entry| entry != directory));
    }
    std::env::join_paths(entries).ok()
}

pub fn apply_node_runtime(environment: &mut std::collections::HashMap<String, String>) {
    let existing = environment
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| value.clone());
    let inherited = std::env::var_os("PATH");
    if let Some(path) = runtime_path(existing.as_deref().map(OsStr::new).or(inherited.as_deref())) {
        environment.retain(|key, _| !key.eq_ignore_ascii_case("PATH"));
        environment.insert("PATH".into(), path.to_string_lossy().into_owned());
    }
}

/// How often a timed wait re-checks a child that has not exited yet.
const POLL_INTERVAL: Duration = Duration::from_millis(25);

/// Builds a command that spawns no console window on Windows.
pub fn hidden_command(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    if let Some(path) = runtime_path(std::env::var_os("PATH").as_deref()) {
        command.env("PATH", path);
    }
    hide_window(&mut command);
    command
}

/// Suppresses the console window of a command that has already been built.
pub fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// Stops a child and every process it launched.
///
/// Killing only the `cmd.exe` of a Windows `.cmd` shim leaves the real program alive holding the
/// inherited pipes, so a reader waiting on those pipes never returns even though the child is gone.
pub fn terminate_process_tree(child: &mut Child) {
    #[cfg(unix)]
    {
        // Both callers create a fresh group before spawning. The group can still exist after
        // its leader exits, while a descendant holds the stdout/stderr pipes open.
        // SAFETY: a negative PID addresses only this child's owned process group.
        unsafe {
            libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
        }
    }
    #[cfg(windows)]
    {
        let pid = child.id().to_string();
        let mut taskkill = hidden_command("taskkill.exe");
        taskkill
            .args(["/PID", &pid, "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let _ = taskkill.status();
    }

    // This is also the non-Windows implementation and a fallback if taskkill could not run.
    let _ = child.kill();
    let _ = child.wait();
}

/// Gives timed probes/installers a group whose descendants can be terminated together.
pub fn isolate_process_tree(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(not(unix))]
    let _ = command;
}

/// Retries transient `ETXTBSY` errors on Unix.
///
/// In multi-threaded processes, a concurrent `fork()` can briefly inherit a newly written
/// executable's writable file descriptor before `execve()` closes `O_CLOEXEC` descriptors,
/// causing another thread's `spawn()` of that script to fail with `ETXTBSY`.
fn spawn_retrying_busy(command: &mut Command) -> io::Result<Child> {
    #[cfg(unix)]
    {
        const MAX_BUSY_RETRIES: usize = 20;
        const BUSY_RETRY_DELAY: Duration = Duration::from_millis(5);
        let mut attempt = 0;
        loop {
            match command.spawn() {
                Ok(child) => return Ok(child),
                Err(error)
                    if error.raw_os_error() == Some(libc::ETXTBSY)
                        && attempt < MAX_BUSY_RETRIES =>
                {
                    attempt += 1;
                    thread::sleep(BUSY_RETRY_DELAY);
                }
                Err(error) => return Err(error),
            }
        }
    }
    #[cfg(not(unix))]
    {
        command.spawn()
    }
}

/// Runs a command to completion, terminating its whole process tree once `timeout` elapses.
///
/// Output is drained on separate threads: a child that fills a pipe blocks until someone reads it,
/// which would otherwise deadlock the wait loop against the very process it is timing.
pub fn run_with_timeout(command: &mut Command, timeout: Duration) -> io::Result<Output> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(command);
    isolate_process_tree(command);

    let mut child = spawn_retrying_busy(command)?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_reader = thread::spawn(move || read_stream(stdout));
    let stderr_reader = thread::spawn(move || read_stream(stderr));

    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() >= timeout {
            terminate_process_tree(&mut child);
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("命令在 {} 秒内没有结束。", timeout.as_secs()),
            ));
        }
        thread::sleep(POLL_INTERVAL);
    };

    // Waiting on the reader threads is unbounded if an otherwise finished probe left a
    // background child holding its pipes. That child belongs to this invocation as well.
    #[cfg(unix)]
    terminate_process_tree(&mut child);

    Ok(Output {
        status,
        stdout: stdout_reader.join().unwrap_or_default(),
        stderr: stderr_reader.join().unwrap_or_default(),
    })
}

/// Runs a command with `stdin_bytes` piped to its stdin, terminating its process tree on timeout.
pub fn run_with_stdin_and_timeout(
    command: &mut Command,
    stdin_bytes: &[u8],
    timeout: Duration,
) -> io::Result<Output> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(command);
    isolate_process_tree(command);

    let mut child = spawn_retrying_busy(command)?;
    let mut stdin = child.stdin.take();
    let payload = stdin_bytes.to_vec();
    let stdin_writer = thread::spawn(move || {
        if let Some(mut handle) = stdin.take() {
            let _ = handle.write_all(&payload);
            let _ = handle.flush();
        }
    });
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_reader = thread::spawn(move || read_stream(stdout));
    let stderr_reader = thread::spawn(move || read_stream(stderr));

    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() >= timeout {
            terminate_process_tree(&mut child);
            let _ = stdin_writer.join();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("命令在 {} 秒内没有结束。", timeout.as_secs()),
            ));
        }
        thread::sleep(POLL_INTERVAL);
    };

    #[cfg(unix)]
    terminate_process_tree(&mut child);

    let _ = stdin_writer.join();
    Ok(Output {
        status,
        stdout: stdout_reader.join().unwrap_or_default(),
        stderr: stderr_reader.join().unwrap_or_default(),
    })
}

fn read_stream(reader: Option<impl Read>) -> Vec<u8> {
    let mut buffer = Vec::new();
    if let Some(mut reader) = reader {
        let _ = reader.read_to_end(&mut buffer);
    }
    buffer
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_finished_probe_does_not_wait_for_background_children_holding_its_pipes() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "sleep 3 & printf termexo"]);
        let started = Instant::now();
        let output = run_with_timeout(&mut command, Duration::from_millis(100)).unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"termexo");
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[cfg(unix)]
    #[test]
    fn timing_out_a_probe_stops_its_background_work() {
        let marker =
            std::env::temp_dir().join(format!("termexo-timeout-child-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", "(sleep 1; printf alive > \"$1\") & wait", "sh"])
            .arg(&marker);
        let error = run_with_timeout(&mut command, Duration::from_millis(100)).unwrap_err();
        thread::sleep(Duration::from_millis(1200));
        let child_wrote_marker = marker.exists();
        let _ = std::fs::remove_file(&marker);
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(
            !child_wrote_marker,
            "a descendant survived the probe timeout"
        );
    }
    #[cfg(windows)]
    use std::{
        env, fs,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    /// Writes a `.cmd` shim that sleeps, mirroring how npm and the agent CLIs are actually invoked.
    ///
    /// The sleep lives in a script rather than in an argument because Rust escapes arguments for
    /// the C runtime, not for `cmd.exe`: an inline quoted command reaches cmd mangled and exits at
    /// once, which would leave this test passing or failing on timing alone.
    #[cfg(windows)]
    fn sleeping_script() -> PathBuf {
        // Only digits and dashes: cmd.exe treats parentheses as command grouping, so a name like
        // `ThreadId(5).cmd` is cut short and the script is never found.
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = env::temp_dir().join(format!(
            "termexo-process-timeout-{}-{unique}.cmd",
            std::process::id()
        ));
        fs::write(
            &path,
            "@echo off\r\n%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -Command \"Start-Sleep -Seconds 30\"\r\n",
        )
        .unwrap();
        path
    }

    #[test]
    fn captures_output_of_a_command_that_finishes() {
        #[cfg(windows)]
        let mut command = {
            let mut command = Command::new("cmd.exe");
            command.args(["/d", "/c", "echo termexo"]);
            command
        };
        #[cfg(not(windows))]
        let mut command = {
            let mut command = Command::new("echo");
            command.arg("termexo");
            command
        };

        let output = run_with_timeout(&mut command, Duration::from_secs(30)).unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains("termexo"));
    }

    #[cfg(windows)]
    #[test]
    fn stops_a_command_tree_that_outlives_its_timeout() {
        let script = sleeping_script();
        let mut command = Command::new("cmd.exe");
        command.args(["/d", "/c", "call"]).arg(&script);

        let started = Instant::now();
        let error = run_with_timeout(&mut command, Duration::from_millis(500))
            .expect_err("a script sleeping for 30s cannot finish inside its timeout");
        let elapsed = started.elapsed();
        let _ = fs::remove_file(&script);

        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(
            elapsed < Duration::from_secs(10),
            "terminating the process tree took {elapsed:?}"
        );
    }
}
