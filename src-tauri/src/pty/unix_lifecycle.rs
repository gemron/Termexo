use std::collections::{HashMap, HashSet};
use std::io;
use std::time::Duration;

use libc::pid_t;

/// portable-pty starts each Unix shell in its own session. Shell job control can create more
/// process groups in that session, and a detached service can create a new session of its own.
pub(super) fn stop_sessions(leaders: &[pid_t]) -> io::Result<()> {
    let leaders: HashSet<_> = leaders
        .iter()
        .copied()
        .filter(|&pid| {
            // SAFETY: getsid only reads metadata for a positive PID. The shell must still lead
            // the PTY session before we use its PID to discover children.
            pid > 1 && unsafe { libc::getsid(pid) } == pid
        })
        .collect();
    if leaders.is_empty() {
        return Ok(());
    }

    let mut ps = std::process::Command::new("/bin/ps");
    ps.args(["-A", "-o", "pid=", "-o", "ppid="]);
    let processes = crate::process::run_with_timeout(&mut ps, Duration::from_secs(1))
        .ok()
        .filter(|output| output.status.success());
    let Some(processes) = processes else {
        return stop_groups(leaders);
    };

    let mut owned = Vec::new();
    let mut children: HashMap<pid_t, Vec<pid_t>> = HashMap::new();
    for line in String::from_utf8_lossy(&processes.stdout).lines() {
        let mut fields = line.split_whitespace();
        let (Some(pid @ 2..), Some(parent)) = (
            fields.next().and_then(|field| field.parse::<pid_t>().ok()),
            fields.next().and_then(|field| field.parse::<pid_t>().ok()),
        ) else {
            continue;
        };
        children.entry(parent).or_default().push(pid);
        // SAFETY: getsid reads kernel metadata for a single positive process ID.
        if leaders.contains(&unsafe { libc::getsid(pid) }) {
            owned.push(pid);
        }
    }

    // Start from every member of a terminal session so detached children still get picked up
    // when their direct ancestor is a shell job rather than the terminal's original shell.
    let mut seen: HashSet<_> = owned.iter().copied().collect();
    let mut index = 0;
    while let Some(&pid) = owned.get(index) {
        if let Some(descendants) = children.remove(&pid) {
            owned.extend(descendants.into_iter().filter(|child| seen.insert(*child)));
        }
        index += 1;
    }

    // Signal detached descendants before the session leaders can reparent them.
    for pid in owned.into_iter().rev().filter(|pid| !leaders.contains(pid)) {
        // SAFETY: every positive PID belongs to an owned session or descends from one.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
    stop_groups(leaders)
}

fn stop_groups(leaders: HashSet<pid_t>) -> io::Result<()> {
    let mut result = Ok(());
    for root in leaders {
        // SAFETY: the group was created for this terminal by portable-pty.
        if unsafe { libc::kill(-root, libc::SIGKILL) } == -1 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                result = Err(error);
            }
        }
    }
    result
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::os::unix::process::{CommandExt, ExitStatusExt};
    use std::process::Command;
    use std::time::Instant;

    #[test]
    fn stops_a_detached_child_of_a_live_terminal_session() {
        let temp = tempfile::tempdir().unwrap();
        let pid_file = temp.path().join("detached.pid");
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            "setsid /bin/sleep 10 & worker=$!; printf '%s' \"$worker\" > \"$1\"; wait \"$worker\"",
            "termexo-test-shell",
        ]).arg(&pid_file);
        // SAFETY: the child setup performs only the async-signal-safe setsid syscall.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let mut shell = command.spawn().unwrap();
        let leader = pid_t::try_from(shell.id()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        let worker = loop {
            let pid = std::fs::read_to_string(&pid_file)
                .ok()
                .and_then(|pid| pid.parse::<pid_t>().ok());
            if let Some(pid) = pid.filter(|&pid| pid > 1 && unsafe { libc::getsid(pid) } == pid) {
                break pid;
            }
            assert!(
                Instant::now() < deadline,
                "the detached test worker did not start"
            );
            std::thread::sleep(Duration::from_millis(10));
        };

        stop_sessions(&[leader]).unwrap();
        assert_eq!(shell.wait().unwrap().signal(), Some(libc::SIGKILL));
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let stat = std::fs::read_to_string(format!("/proc/{worker}/stat"));
            if stat.is_err() || stat.is_ok_and(|stat| stat.contains(") Z ")) {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "a detached terminal child survived shutdown"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
