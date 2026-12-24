use std::io;
use std::mem::size_of;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{HANDLE, WAIT_TIMEOUT};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForSingleObject};

/// The kernel owns the descendant list, including children that detach from the console.
pub(super) struct ProcessJob {
    job: OwnedHandle,
    // Keep the named event open until the shell has had a chance to open it, including when
    // PowerShell startup is slower than the parent's assignment to the job.
    start: Option<StartEvent>,
    codex: bool,
}

struct StartEvent {
    name: String,
    event: OwnedHandle,
}

/// After Ctrl+C PowerShell stays alive. An npm-installed CLI's bare name may then
/// resolve to a blocked .ps1 instead of the .cmd we just used. Keep the exact
/// launcher available in this PTY only, without changing execution policy or PATH.
pub(super) fn agent_shell_command(command: &str, agent: &str) -> Option<String> {
    let name = match agent {
        "antigravity" => "agy",
        "claude" | "codex" | "opencode" | "grok" | "kimi" | "amp" | "pi" => agent,
        _ => return None,
    };
    // Only accept the single-quoted executable emitted by platform::shell_invoke.
    // Never turn a model, prompt or another argument into an alias.
    let mut chars = command.strip_prefix("& '")?.chars().peekable();
    let mut executable = String::new();
    loop {
        let ch = chars.next()?;
        if ch == '\'' && chars.next_if_eq(&'\'').is_none() {
            break;
        }
        executable.push(ch);
    }
    let path = std::path::Path::new(&executable);
    if !path.is_absolute()
        || !path.file_stem()?.to_str()?.eq_ignore_ascii_case(name)
        || !matches!(
            path.extension()?.to_str()?.to_ascii_lowercase().as_str(),
            "cmd" | "exe"
        )
        || !path.with_extension("ps1").is_file()
    {
        return None;
    }
    Some(format!(
        "Set-Alias -Scope Global -Name {name} -Value {} -ErrorAction SilentlyContinue; {command}",
        crate::platform::shell_quote(&executable)
    ))
}

impl ProcessJob {
    pub(super) fn new(gate_startup: bool) -> Result<Self, String> {
        // SAFETY: the unnamed job and optional event are created with non-inheritable handles.
        let job = unsafe {
            let job = CreateJobObjectW(None, PCWSTR::null()).map_err(|error| error.to_string())?;
            let job = OwnedHandle::from_raw_handle(job.0);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                HANDLE(job.as_raw_handle()),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .map_err(|error| error.to_string())?;
            job
        };
        let start = if gate_startup {
            let name = format!(
                "Local\\Termexo-PTY-{}",
                crate::remote::token::generate_token()?
            );
            // SAFETY: the owned name is NUL-terminated and CreateEventW returns a new handle.
            let event = unsafe {
                let event = CreateEventW(None, true, false, &HSTRING::from(&name))
                    .map_err(|error| error.to_string())?;
                OwnedHandle::from_raw_handle(event.0)
            };
            Some(StartEvent { name, event })
        } else {
            None
        };
        Ok(Self {
            job,
            start,
            codex: false,
        })
    }

    pub(super) fn gate_command(&mut self, command: &str, codex: bool) -> Option<String> {
        self.codex = codex;
        self.start.as_ref().map(|start| {
            // The startup event stays signalled after release. Only the parent PowerShell,
            // after the foreground Codex process has actually returned successfully, resets
            // it. Terminal text alone must never authorize replacing a running agent.
            let run = if codex {
                format!(
                    "try {{ {command}; if ($? -and $LASTEXITCODE -eq 0) {{ [void]$termexoPtyStart.Reset() }} }} \
                     finally {{ $termexoPtyStart.Dispose() }}"
                )
            } else {
                format!("$termexoPtyStart.Dispose(); {command}")
            };
            format!(
                "try {{ $termexoPtyStart = [Threading.EventWaitHandle]::OpenExisting('{}'); \
                 if (!$termexoPtyStart.WaitOne(15000)) {{ exit 1 }} }} catch {{ Write-Error $_; exit 1 }}; {run}",
                start.name,
            )
        })
    }

    pub(super) fn codex_returned(&self) -> bool {
        // Sessions are published only after release_startup has signalled this event.
        self.codex
            && self.start.as_ref().is_some_and(|start| {
                // SAFETY: the job owns this handle throughout the non-blocking check.
                unsafe {
                    WaitForSingleObject(HANDLE(start.event.as_raw_handle()), 0) == WAIT_TIMEOUT
                }
            })
    }

    pub(super) fn note_input(&mut self, data: &[u8]) {
        if !self.codex_returned() {
            return;
        }
        // xterm may reply to a focus, cursor-position or device query without a
        // keystroke. Arrows, pasted text and other keys mean the shell is in use.
        let reply = matches!(data, b"\x1b[I" | b"\x1b[O")
            || (data.starts_with(b"\x1b[")
                && matches!(data.last(), Some(b'R' | b'c'))
                && data[2..data.len() - 1]
                    .iter()
                    .all(|c| c.is_ascii_digit() || matches!(c, b';' | b'?' | b'>')));
        if !reply {
            self.codex = false;
        }
    }

    pub(super) fn attach(&self, process: RawHandle) -> io::Result<()> {
        // SAFETY: both handles remain open throughout the call. The process belongs to this PTY.
        unsafe { AssignProcessToJobObject(HANDLE(self.job.as_raw_handle()), HANDLE(process)) }
            .map_err(io::Error::other)
    }

    pub(super) fn release_startup(&self) -> io::Result<()> {
        if let Some(start) = &self.start {
            // SAFETY: the event remains open for this call and until the job is dropped.
            unsafe { SetEvent(HANDLE(start.event.as_raw_handle())) }.map_err(io::Error::other)?;
        }
        Ok(())
    }

    pub(super) fn terminate(&self) -> io::Result<()> {
        // SAFETY: the job is still open and only contains the terminal's own process tree.
        unsafe { TerminateJobObject(HANDLE(self.job.as_raw_handle()), 1) }.map_err(io::Error::other)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::WAIT_OBJECT_0;
    use windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, CREATE_NO_WINDOW, PROCESS_SYNCHRONIZE,
    };

    fn encoded(command: &str) -> String {
        let bytes: Vec<_> = command.encode_utf16().flat_map(u16::to_le_bytes).collect();
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn spawn_hidden_powershell(command: &str) -> String {
        let encoded = encoded(command);
        format!(
            "$info = [Diagnostics.ProcessStartInfo]::new('powershell.exe', '-NoProfile -EncodedCommand {encoded}'); \
             $info.UseShellExecute = $false; $info.CreateNoWindow = $true;"
        )
    }

    #[test]
    fn manual_resume_uses_the_same_shim_in_a_restricted_powershell() {
        let temp = tempfile::Builder::new()
            .prefix("agent's bin ")
            .tempdir()
            .unwrap();
        let mut script = String::new();
        for agent in [
            "claude",
            "codex",
            "opencode",
            "grok",
            "kimi",
            "amp",
            "pi",
            "antigravity",
        ] {
            let name = if agent == "antigravity" { "agy" } else { agent };
            let shim = temp.path().join(format!("{name}.cmd"));
            std::fs::write(&shim, "@echo off\r\necho %1\r\n").unwrap();
            let launch = crate::platform::shell_invoke(shim.to_str().unwrap());
            assert!(agent_shell_command(&launch, agent).is_none());
            std::fs::write(shim.with_extension("ps1"), "throw 'wrong launcher'").unwrap();
            assert!(agent_shell_command(&launch, "shell").is_none());
            assert!(agent_shell_command(&format!("echo {launch}"), agent).is_none());
            let wrapped = agent_shell_command(&format!("{launch} first"), agent).unwrap();
            script.push_str(&format!("{wrapped}; {name} --resume; "));
        }
        let output = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Restricted",
                "-EncodedCommand",
                &encoded(&script),
            ])
            .creation_flags(CREATE_NO_WINDOW.0)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .collect::<Vec<_>>(),
            ["first", "--resume"].repeat(8)
        );
    }

    #[test]
    fn codex_update_requires_a_clean_foreground_exit_and_an_untouched_shell() {
        let temp = tempfile::tempdir().unwrap();
        let shim = temp.path().join("test codex.cmd");
        std::fs::write(
            &shim,
            "@echo off\r\necho Update ran successfully! Please restart Codex.\r\nexit /b %1\r\n",
        )
        .unwrap();
        for (codex, code) in [(true, 0), (true, 1), (false, 0)] {
            let mut job = ProcessJob::new(true).unwrap();
            let command = format!("& '.\\test codex.cmd' {code}");
            let gated = job.gate_command(&command, codex).unwrap();
            let shell = Command::new("powershell.exe")
                .args(["-NoProfile", "-EncodedCommand", &encoded(&gated)])
                .current_dir(temp.path())
                .creation_flags(CREATE_NO_WINDOW.0)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            job.attach(shell.as_raw_handle()).unwrap();
            job.release_startup().unwrap();
            assert!(!job.codex_returned());
            let output = shell.wait_with_output().unwrap();
            assert!(String::from_utf8_lossy(&output.stdout).contains("Please restart Codex."));
            assert_eq!(job.codex_returned(), codex && code == 0);
            job.note_input(b"\x1b[I");
            job.note_input(b"\x1b[24;12R");
            assert_eq!(job.codex_returned(), codex && code == 0);
            job.note_input(b"\x1b[A");
            assert!(!job.codex_returned());
        }
    }

    #[test]
    fn dropping_a_terminal_job_stops_its_detached_service_and_mcp_child() {
        let temp = tempfile::tempdir().unwrap();
        let marker = temp.path().join("descendants.txt");
        let marker_arg = crate::platform::shell_quote(&marker.to_string_lossy());
        let worker = spawn_hidden_powershell("Start-Sleep -Seconds 60");
        let service = spawn_hidden_powershell(&format!(
            "{worker} $mcp = [Diagnostics.Process]::Start($info); \
             Set-Content -LiteralPath {marker_arg} -Value \"$PID $($mcp.Id)\"; Start-Sleep -Seconds 60"
        ));
        let startup = format!(
            "{service} [Diagnostics.Process]::Start($info) | Out-Null; Start-Sleep -Seconds 60"
        );
        let mut job = ProcessJob::new(true).unwrap();
        let gated = job.gate_command(&startup, false).unwrap();
        // Test the Windows job and its startup gate independently of ConPTY teardown.
        let mut child = Command::new("powershell.exe")
            .args(["-NoProfile", "-EncodedCommand", &encoded(&gated)])
            .current_dir(temp.path())
            .creation_flags(CREATE_NO_WINDOW.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        job.attach(child.as_raw_handle()).unwrap();
        job.release_startup().unwrap();

        let deadline = Instant::now() + Duration::from_secs(20);
        let descendants = loop {
            let ids: Vec<u32> = std::fs::read_to_string(&marker)
                .unwrap_or_default()
                .split_whitespace()
                .filter_map(|id| id.parse().ok())
                .collect();
            if ids.len() == 2 {
                break ids;
            }
            assert!(
                Instant::now() < deadline,
                "the fixture did not start its descendants; shell status {:?}",
                child.try_wait(),
            );
            std::thread::sleep(Duration::from_millis(25));
        };
        let handles: Vec<_> = descendants
            .into_iter()
            .map(|pid| {
                // SAFETY: OpenProcess returns a new owned handle for each live fixture PID.
                unsafe {
                    let handle = OpenProcess(PROCESS_SYNCHRONIZE, false, pid).unwrap();
                    OwnedHandle::from_raw_handle(handle.0)
                }
            })
            .collect();
        drop(job);
        for handle in handles {
            // SAFETY: the process handle is owned throughout the bounded wait.
            assert_eq!(
                unsafe { WaitForSingleObject(HANDLE(handle.as_raw_handle()), 5000) },
                WAIT_OBJECT_0
            );
        }
    }
}
