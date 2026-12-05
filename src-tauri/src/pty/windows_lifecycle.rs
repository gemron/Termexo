use std::io;
use std::mem::size_of;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows::Win32::System::Threading::{CreateEventW, SetEvent};

/// The kernel owns the descendant list, including children that detach from the console.
pub(super) struct ProcessJob {
    job: OwnedHandle,
    // Keep the named event open until the shell has had a chance to open it, including when
    // PowerShell startup is slower than the parent's assignment to the job.
    start: Option<StartEvent>,
}

struct StartEvent {
    name: String,
    event: OwnedHandle,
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
        Ok(Self { job, start })
    }

    pub(super) fn gate_command(&self, command: &str) -> Option<String> {
        self.start.as_ref().map(|start| {
            format!(
                "try {{ $termexoPtyStart = [Threading.EventWaitHandle]::OpenExisting('{}'); \
                 try {{ if (!$termexoPtyStart.WaitOne(15000)) {{ exit 1 }} }} \
                 finally {{ $termexoPtyStart.Dispose() }} }} catch {{ Write-Error $_; exit 1 }}; {command}",
                start.name,
            )
        })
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
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    use std::io::Read;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::WAIT_OBJECT_0;
    use windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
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
    fn dropping_a_terminal_job_stops_its_detached_service_and_mcp_child() {
        let temp = tempfile::tempdir().unwrap();
        let marker = temp.path().join("descendants.txt");
        let marker_arg = crate::platform::shell_quote(&marker.to_string_lossy());
        let worker = spawn_hidden_powershell("Start-Sleep -Seconds 60");
        let service = spawn_hidden_powershell(&format!(
            "{worker} $mcp = [Diagnostics.Process]::Start($info); \
             Set-Content -LiteralPath {marker_arg} -Value \"$PID $($mcp.Id)\"; Start-Sleep -Seconds 60"
        ));
        let startup = format!("{service} [Diagnostics.Process]::Start($info) | Out-Null");
        let job = ProcessJob::new(true).unwrap();
        let mut shell = CommandBuilder::new("powershell.exe");
        shell.cwd(temp.path());
        let gated = job.gate_command(&startup).unwrap();
        assert!(super::super::configure_shell(
            &mut shell,
            "powershell.exe",
            Some(&gated)
        ));
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut child = pair.slave.spawn_command(shell).unwrap();
        job.attach(child.as_raw_handle().unwrap()).unwrap();
        drop(pair.slave);
        let _writer = pair.master.take_writer().unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let output = Arc::new(Mutex::new(Vec::new()));
        let collected = output.clone();
        std::thread::spawn(move || {
            let mut buffer = [0; 1024];
            while let Ok(n @ 1..) = reader.read(&mut buffer) {
                collected.lock().unwrap().extend_from_slice(&buffer[..n]);
            }
        });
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
                "the fixture did not start its descendants; shell status {:?}, output {}",
                child.try_wait(),
                String::from_utf8_lossy(&output.lock().unwrap()),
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
