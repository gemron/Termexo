use crate::runtime::{AppHandle, State};
#[cfg(feature = "desktop")]
use tauri::{ipc::Channel, Manager};

use crate::config::CredentialStore;
use crate::database::WorkspaceDatabase;
use crate::update::{self, UpdateChannel, UpdateCheck};
#[cfg(feature = "desktop")]
use crate::update::{DownloadProgress, InstallMethod, StagedUpdate};

#[cfg(feature = "desktop")]
#[derive(Default)]
pub(crate) struct UpdateStore(tokio::sync::Mutex<Option<StagedUpdate>>);

#[crate::runtime::command]
pub async fn check_for_update(
    app: AppHandle,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    prefer_china: Option<bool>,
    use_configured_registry: Option<bool>,
    channel: Option<UpdateChannel>,
) -> Result<UpdateCheck, String> {
    let network = update_network(&database, &credentials, use_configured_registry)?;
    update::check_for_update(
        &crate::runtime::version(&app),
        prefer_china.unwrap_or(false),
        &network,
        channel.unwrap_or_default(),
    )
    .await
}

/// Only versioned release pages from the project can be opened by this command.
#[cfg(feature = "desktop")]
#[tauri::command(async)]
pub fn open_release_page(url: Option<String>) -> Result<(), String> {
    let target = url.unwrap_or_else(|| update::RELEASES_PAGE.to_owned());
    let tagged_release = target
        .strip_prefix(update::RELEASES_TAG)
        .and_then(|tag| tag.strip_prefix('v'))
        .is_some_and(|version| update::version_tag(version) == Some(version));
    if target != update::RELEASES_PAGE && !tagged_release {
        return Err("仅支持打开 Termexo 的发布页面。".into());
    }
    open_url(&target)
}

#[cfg(feature = "desktop")]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn download_update(
    app: AppHandle,
    pending: State<'_, UpdateStore>,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    version: String,
    prefer_china: bool,
    use_configured_registry: Option<bool>,
    channel: Option<UpdateChannel>,
    progress: Channel<DownloadProgress>,
) -> Result<(), String> {
    if !channel.unwrap_or_default().allows(&version) {
        return Err("版本与当前更新渠道不匹配，请重新检查。".into());
    }
    let mut staged = pending.0.try_lock().map_err(|_| "更新正在进行中。")?;
    if staged
        .as_ref()
        .is_some_and(|saved| saved.version == version && saved.file.is_file())
    {
        return Ok(());
    }
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;
    let network = update_network(&database, &credentials, use_configured_registry)?;
    let update = update::stage_update(
        &cache,
        &app.package_info().version.to_string(),
        &version,
        prefer_china,
        &network,
        channel.unwrap_or_default(),
        |event| {
            let _ = progress.send(event);
        },
    )
    .await?;
    *staged = Some(update);
    Ok(())
}

fn update_network(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    use_registry: Option<bool>,
) -> Result<update::UpdateNetwork, String> {
    // Updating the application is independent of whichever workspace is currently open.
    let profile = database
        .find_effective_network_profile(None)
        .map_err(|error| error.to_string())?;
    let password = profile
        .as_ref()
        .and_then(|profile| profile.credential_target.as_deref())
        .map(|target| credentials.get(target))
        .transpose()
        .map_err(|error| error.to_string())?;
    update::UpdateNetwork::from_profile(
        profile.as_ref(),
        password.as_deref(),
        use_registry.unwrap_or(true),
    )
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn install_downloaded_update(
    app: AppHandle,
    pending: State<'_, UpdateStore>,
    version: String,
    channel: Option<UpdateChannel>,
) -> Result<InstallMethod, String> {
    if !channel.unwrap_or_default().allows(&version) {
        return Err("版本与当前更新渠道不匹配，请重新检查。".into());
    }
    let mut staged = pending.0.try_lock().map_err(|_| "更新正在进行中。")?;
    let saved = staged
        .as_ref()
        .filter(|saved| saved.version == version && saved.file.is_file())
        .ok_or("请先下载该版本的安装包。")?;
    let file = saved.file.clone();
    let package = saved.package;
    let method =
        crate::runtime::async_runtime::spawn_blocking(move || launch_installer(&file, package))
            .await
            .map_err(|error| error.to_string())??;
    if method == InstallMethod::Restart {
        // The Windows helper needs the verified file after Termexo exits.
        if let Some(saved) = staged.take() {
            let _ = saved.directory.keep();
        }
        app.exit(0);
    }
    Ok(method)
}

// Pass paths by environment rather than interpolating file names into PowerShell source.
// The helper waits for the running executable to unlock, waits strictly for the installer PID
// (never for child processes such as a newly launched Termexo), and reports failures after exit.
#[cfg(feature = "desktop")]
#[cfg(windows)]
const WINDOWS_UPDATE_HELPER_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$termexoUpdatePid = [int]$env:TERMEXO_UPDATE_PID
$termexoPackage = $env:TERMEXO_UPDATE_PACKAGE
$termexoProcessName = if ($env:TERMEXO_UPDATE_PROCESS_NAME) { $env:TERMEXO_UPDATE_PROCESS_NAME } else { 'termexo' }
$termexoLog = Join-Path (Split-Path -Parent $termexoPackage) 'install.log'
$termexoFailed = $false
$termexoShouldRelaunch = $true
try {
    Wait-Process -Id $termexoUpdatePid -Timeout 60 -ErrorAction SilentlyContinue
    if (Get-Process -Id $termexoUpdatePid -ErrorAction SilentlyContinue) {
        throw 'Termexo did not exit in time.'
    }
    switch ($env:TERMEXO_UPDATE_MODE) {
        'npm' {
            & npm.cmd install --global --offline --ignore-scripts --no-audit --no-fund --prefix $env:TERMEXO_UPDATE_PREFIX $termexoPackage *> $termexoLog
            if ($LASTEXITCODE -ne 0) { throw "npm exited with code $LASTEXITCODE." }
            $termexoLauncher = Join-Path $env:TERMEXO_UPDATE_PREFIX 'node_modules\termexo\bin\termexo.js'
            $termexoNode = if ($env:TERMEXO_NODE_PATH) { $env:TERMEXO_NODE_PATH } else { 'node.exe' }
            & $termexoNode $termexoLauncher start *>> $termexoLog
            if ($LASTEXITCODE -ne 0) { throw "Termexo launcher exited with code $LASTEXITCODE." }
            $termexoShouldRelaunch = $false
        }
        'exe' {
            $termexoInstaller = Start-Process -FilePath $termexoPackage -WindowStyle Normal -PassThru
            $null = $termexoInstaller.Handle
            $termexoInstaller.WaitForExit()
            if ($termexoInstaller.ExitCode -eq 0) {
                # The NSIS finish page owns launching the newly installed app; do not relaunch
                # again after the user later closes it or unchecks "Run Termexo".
                $termexoShouldRelaunch = $false
            } elseif ($termexoInstaller.ExitCode -notin @(1, 2)) {
                throw "Installer exited with code $($termexoInstaller.ExitCode)."
            }
        }
        'msi' {
            $termexoInstaller = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\msiexec.exe') -ArgumentList ('/i "' + $termexoPackage + '"') -WindowStyle Normal -PassThru
            $null = $termexoInstaller.Handle
            $termexoInstaller.WaitForExit()
            if ($termexoInstaller.ExitCode -notin @(0, 1602, 1641, 3010)) {
                throw "Windows Installer exited with code $($termexoInstaller.ExitCode)."
            }
        }
    }
} catch {
    $termexoFailed = $true
    $termexoShouldRelaunch = $true
    Add-Content -LiteralPath $termexoLog -Value ([string]$_) -ErrorAction SilentlyContinue
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show("Termexo update failed.$([Environment]::NewLine)$([string]$_)$([Environment]::NewLine)$termexoLog", 'Termexo') | Out-Null
} finally {
    if ($termexoShouldRelaunch -and (Test-Path -LiteralPath $env:TERMEXO_UPDATE_EXE) -and !(Get-Process -Name $termexoProcessName -ErrorAction SilentlyContinue)) {
        Start-Process -FilePath $env:TERMEXO_UPDATE_EXE -WindowStyle Normal
    }
    Remove-Item -LiteralPath $termexoPackage -ErrorAction SilentlyContinue
    if (!$termexoFailed) {
        Remove-Item -LiteralPath $termexoLog -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath (Split-Path -Parent $termexoPackage) -ErrorAction SilentlyContinue
    }
}
"#;

#[cfg(feature = "desktop")]
#[cfg(windows)]
fn launch_installer(
    file: &std::path::Path,
    package: update::PackageKind,
) -> Result<InstallMethod, String> {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use update::PackageKind;

    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let mut helper = Command::new("powershell.exe");
    let mode = match package {
        PackageKind::Npm => {
            let prefix =
                update::windows_npm_install_prefix(&executable).ok_or("无法确定 npm 安装路径。")?;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let output = Command::new("cmd.exe")
                .args(["/D", "/C", "npm.cmd prefix --global"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|error| format!("无法运行 npm：{error}"))?;
            let configured = PathBuf::from(String::from_utf8_lossy(&output.stdout).trim());
            let expected = prefix.canonicalize().ok();
            let configured = configured.canonicalize().ok();
            if !output.status.success() || expected.is_none() || expected != configured {
                return Err(
                    "当前 npm 的全局目录与 Termexo 的安装目录不同，请从原安装环境更新。".into(),
                );
            }
            helper
                .env("TERMEXO_UPDATE_PREFIX", prefix)
                .current_dir(std::env::temp_dir());
            "npm"
        }
        PackageKind::WindowsExe => "exe",
        PackageKind::WindowsMsi => "msi",
        _ => return Err("当前平台无法运行此安装包。".into()),
    };

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    helper
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            WINDOWS_UPDATE_HELPER_SCRIPT,
        ])
        .env("TERMEXO_UPDATE_PID", std::process::id().to_string())
        .env("TERMEXO_UPDATE_MODE", mode)
        .env("TERMEXO_UPDATE_PACKAGE", file)
        .env("TERMEXO_UPDATE_EXE", executable)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|error| format!("无法启动更新程序：{error}"))?;
    Ok(InstallMethod::Restart)
}

#[cfg(feature = "desktop")]
#[cfg(not(windows))]
fn launch_installer(
    file: &std::path::Path,
    _package: update::PackageKind,
) -> Result<InstallMethod, String> {
    let opener = if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    };
    let status = std::process::Command::new(opener).arg(file).status();
    if status.is_ok_and(|status| status.success()) {
        Ok(InstallMethod::OpenInstaller)
    } else {
        Err(format!(
            "无法打开安装包，请在文件管理器中打开：{}",
            file.display()
        ))
    }
}

#[cfg(feature = "desktop")]
#[cfg(windows)]
pub(crate) fn open_url(url: &str) -> Result<(), String> {
    use std::process::Command;
    // `rundll32 url.dll,FileProtocolHandler` hands the URL to the default browser without
    // going through a shell, so the URL is never parsed as a command line.
    Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法打开发布页面：{error}"))
}

#[cfg(target_os = "macos")]
pub(crate) fn open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法打开发布页面：{error}"))
}

#[cfg(target_os = "linux")]
pub(crate) fn open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法打开链接，请确认已安装 xdg-utils：{error}"))
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(crate) fn open_url(_url: &str) -> Result<(), String> {
    Err("当前平台不支持打开发布页面。".into())
}

#[cfg(feature = "desktop")]
#[cfg(all(test, windows))]
mod tests {
    use super::WINDOWS_UPDATE_HELPER_SCRIPT;
    use std::fs;
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use std::time::{Duration, Instant};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn exited_dummy_pid() -> u32 {
        let mut child = Command::new("cmd.exe")
            .args(["/D", "/C", "exit", "/b", "0"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .expect("dummy process should spawn");
        let pid = child.id();
        let _ = child.wait();
        pid
    }

    #[test]
    fn windows_exe_update_helper_does_not_wait_for_spawned_app_or_reopen_after_close() {
        let dir = tempfile::tempdir().expect("temp dir");
        let stage_dir = dir.path().join("staged");
        fs::create_dir_all(&stage_dir).expect("stage dir");

        let reopened_marker = dir.path().join("reopened.marker");
        let fake_exe = dir.path().join("fake-termexo.cmd");
        let fake_installer = stage_dir.join("Termexo_test_x64-setup.cmd");

        fs::write(
            &fake_exe,
            format!(
                "@echo off\r\necho reopened > \"{}\"\r\n",
                reopened_marker.display()
            ),
        )
        .expect("write fake exe");

        // Simulates NSIS launching the newly installed Termexo (which stays open for 15s)
        // right before the NSIS installer process itself exits with code 0.
        let installer_done = dir.path().join("installer.done");
        fs::write(
            &fake_installer,
            format!(
                "@echo off\r\nstart \"\" /B ping.exe -n 16 127.0.0.1 >nul\r\necho done > \"{}\"\r\nexit /b 0\r\n",
                installer_done.display()
            ),
        )
        .expect("write fake installer");

        let dummy_pid = exited_dummy_pid();
        let started = Instant::now();
        let status = Command::new("powershell.exe")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                WINDOWS_UPDATE_HELPER_SCRIPT,
            ])
            .env("TERMEXO_UPDATE_PID", dummy_pid.to_string())
            .env("TERMEXO_UPDATE_MODE", "exe")
            .env("TERMEXO_UPDATE_PACKAGE", &fake_installer)
            .env("TERMEXO_UPDATE_EXE", &fake_exe)
            .env(
                "TERMEXO_UPDATE_PROCESS_NAME",
                "termexo-nonexistent-test-proc",
            )
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .expect("run helper script");
        let elapsed = started.elapsed();

        assert!(
            installer_done.exists(),
            "fake installer should have run to completion"
        );
        assert!(status.success(), "helper failed with status {status:?}");
        assert!(
            elapsed < Duration::from_secs(10),
            "helper waited for child process spawned by installer: took {elapsed:?}"
        );
        assert!(
            !reopened_marker.exists(),
            "helper must not relaunch Termexo after a successful NSIS install"
        );
        assert!(
            !fake_installer.exists(),
            "temporary installer package should be cleaned up"
        );
    }

    #[test]
    fn windows_exe_update_helper_relaunches_app_when_installer_is_cancelled() {
        let dir = tempfile::tempdir().expect("temp dir");
        let stage_dir = dir.path().join("staged");
        fs::create_dir_all(&stage_dir).expect("stage dir");

        let relaunched_marker = dir.path().join("relaunched.marker");
        let fake_exe = dir.path().join("fake-termexo.cmd");
        let fake_installer = stage_dir.join("Termexo_test_x64-setup.cmd");

        fs::write(
            &fake_exe,
            format!(
                "@echo off\r\necho relaunched > \"{}\"\r\n",
                relaunched_marker.display()
            ),
        )
        .expect("write fake exe");
        // NSIS returns exit code 2 when the user cancels the installation wizard.
        fs::write(&fake_installer, "@echo off\r\nexit /b 2\r\n").expect("write fake installer");

        let dummy_pid = exited_dummy_pid();
        let output = Command::new("powershell.exe")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                WINDOWS_UPDATE_HELPER_SCRIPT,
            ])
            .env("TERMEXO_UPDATE_PID", dummy_pid.to_string())
            .env("TERMEXO_UPDATE_MODE", "exe")
            .env("TERMEXO_UPDATE_PACKAGE", &fake_installer)
            .env("TERMEXO_UPDATE_EXE", &fake_exe)
            .env(
                "TERMEXO_UPDATE_PROCESS_NAME",
                "termexo-nonexistent-test-proc",
            )
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .expect("run helper script");

        assert!(
            output.status.success(),
            "helper failed: stdout={} stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );

        let deadline = Instant::now() + Duration::from_secs(5);
        while !relaunched_marker.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            relaunched_marker.exists(),
            "helper should relaunch Termexo when the user cancels the NSIS installer"
        );
    }
}
