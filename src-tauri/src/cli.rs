#[cfg(unix)]
use crate::platform::shell_quote;
use std::collections::HashMap;
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};

use crate::agent::{
    AgentAdapter, AgentInstallation, AmpAdapter, AntigravityAdapter, ClaudeCodeAdapter, CodexCliAdapter,
    GrokBuildAdapter, KimiAdapter, OpenCodeAdapter, PiAdapter,
};
use crate::config::NetworkProfile;
use crate::process::{hide_window, terminate_process_tree};

const VERSION_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_CAPTURED_OUTPUT_BYTES: usize = 128 * 1024;
const NPM_OVERRIDE_ENV: &str = "TERMEXO_NPM_PATH";
const SCRIPT_SHELL_LABEL: &str = if cfg!(windows) { "PowerShell" } else { "Bash" };

/// A script install always fetches the current release; there is no version to ask for.
const SCRIPT_TARGET_VERSION: &str = "latest";
/// The value a request carries to ask for the vendor's script rather than npm.
const SCRIPT_INSTALLER: &str = "script";
const NPM_INSTALLER: &str = "npm";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliOperationRequest {
    pub agent_type: String,
    /// `npm` or `script`; the agent's own default when absent.
    pub installer: Option<String>,
    pub target_version: Option<String>,
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub confirmed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliOperationPlan {
    pub agent_type: String,
    pub display_name: String,
    pub package_name: String,
    pub target_version: String,
    /// `npm` for a published package, `script` for a vendor installer or native updater.
    pub installer: String,
    /// False when the agent's installer offers no version to pin, as a script install does not.
    pub supports_version: bool,
    pub package_spec: String,
    /// `install`, `upgrade`, or `reinstall` when the installed version already matches.
    pub action: String,
    pub current_version: Option<String>,
    /// Version the registry resolves `target_version` to, when it could be queried.
    pub resolved_version: Option<String>,
    /// True when the installed version already equals the resolved one.
    pub up_to_date: bool,
    pub npm_path: Option<String>,
    pub npm_version: Option<String>,
    pub command_preview: String,
    pub network_profile_id: Option<String>,
    pub network_profile_name: Option<String>,
    pub npm_registry: Option<String>,
    pub ready: bool,
    pub diagnostic: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliOperationOutputEvent {
    pub agent_type: String,
    /// `"command"`, `"stdout"`, `"stderr"`, or `"status"`.
    pub stream: String,
    pub text: String,
}

pub type CliOutputCallback = Arc<dyn Fn(CliOperationOutputEvent) + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliOperationResult {
    pub success: bool,
    /// True when the user manually stopped the running installation or update.
    #[serde(default)]
    pub cancelled: bool,
    pub plan: CliOperationPlan,
    pub installation: AgentInstallation,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u128,
    pub diagnostic: String,
    /// True when an installation changed (or may have changed) an existing CLI and Termexo
    /// attempted to put the previously detected version back.
    pub rollback_attempted: bool,
    /// `None` means no rollback was necessary. A performed rollback records its health result.
    pub rollback_succeeded: Option<bool>,
    pub rollback_diagnostic: Option<String>,
}

#[derive(Default)]
pub struct CliOperationManager {
    running: AtomicBool,
    cancel_requested: Arc<AtomicBool>,
}

impl CliOperationManager {
    pub fn try_begin(&self) -> bool {
        if self
            .running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            self.cancel_requested.store(false, Ordering::Release);
            true
        } else {
            false
        }
    }

    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.cancel_requested)
    }

    pub fn request_cancel(&self) -> bool {
        if self.running.load(Ordering::Acquire) {
            self.cancel_requested.store(true, Ordering::Release);
            true
        } else {
            false
        }
    }

    pub fn finish(&self) {
        self.cancel_requested.store(false, Ordering::Release);
        self.running.store(false, Ordering::Release);
    }
}

pub fn build_operation_plan(
    request: &CliOperationRequest,
    network_profile: Option<&NetworkProfile>,
) -> Result<CliOperationPlan, String> {
    let definition = definition(&request.agent_type)?;
    let installation = detect_agent(definition.agent_type)?;
    let version_requested = request.target_version.as_deref().is_some_and(|version| {
        !version.trim().is_empty() && version.trim() != SCRIPT_TARGET_VERSION
    });
    let installer =
        if request.installer.is_none() && version_requested && definition.package_name.is_some() {
            choose_installer(&definition, Some(NPM_INSTALLER))?
        } else if request.installer.is_none() {
            recommended_installer(&definition, &installation, find_npm_executable().is_some())?
        } else {
            choose_installer(&definition, request.installer.as_deref())?
        };
    match installer {
        Installer::Npm { package_name } => build_npm_plan(
            &definition,
            package_name,
            request,
            network_profile,
            installation,
        ),
        Installer::Script(script) => Ok(build_script_plan_for_installation(
            &definition,
            script,
            installation,
        )),
    }
}

/// Keep native installations on their official channel, and avoid requiring npm for a vendor
/// that offers a standalone installer. Explicit choices in advanced options still take priority.
fn recommended_installer(
    definition: &CliDefinition,
    installation: &AgentInstallation,
    npm_available: bool,
) -> Result<Installer, String> {
    if let Some(script) = definition.script {
        let native_install = installation.installed
            && script.directory().is_some_and(|directory| {
                installation
                    .executable_path
                    .as_deref()
                    .is_some_and(|path| Path::new(path).starts_with(directory))
            });
        if native_install || !npm_available {
            return Ok(Installer::Script(script));
        }
    }
    choose_installer(definition, None)
}

/// Picks the installer the request asked for, or the agent's own when it asked for none.
///
/// An installer the agent does not have is refused rather than quietly swapped: a request for
/// the vendor's script must never end up running npm instead.
fn choose_installer(
    definition: &CliDefinition,
    requested: Option<&str>,
) -> Result<Installer, String> {
    match requested {
        Some(SCRIPT_INSTALLER) => definition
            .script
            .map(Installer::Script)
            .ok_or_else(|| format!("{} 没有官方安装脚本。", definition.display_name)),
        Some(NPM_INSTALLER) => definition
            .package_name
            .map(|package_name| Installer::Npm { package_name })
            .ok_or_else(|| format!("{} 未发布到 npm。", definition.display_name)),
        Some(other) => Err(format!("不支持的安装方式：{other}")),
        // npm first where both exist: it is the one that can be pinned and rolled back.
        None => definition
            .package_name
            .map(|package_name| Installer::Npm { package_name })
            .or_else(|| definition.script.map(Installer::Script))
            .ok_or_else(|| format!("{} 没有可用的安装方式。", definition.display_name)),
    }
}

/// The plan for a CLI published to npm, which can be pinned, compared and rolled back.
fn build_npm_plan(
    definition: &CliDefinition,
    package_name: &str,
    request: &CliOperationRequest,
    network_profile: Option<&NetworkProfile>,
    installation: AgentInstallation,
) -> Result<CliOperationPlan, String> {
    let target_version = normalize_target_version(request.target_version.as_deref())?;
    let package_spec = format!("{package_name}@{target_version}");
    let npm_path = find_npm_executable();
    let npm_version = npm_path
        .as_deref()
        .and_then(|path| read_npm_version(path).ok());
    let ready = npm_path.is_some() && npm_version.is_some();

    // Ask the registry what the requested tag resolves to. Without this an already-current CLI
    // still reads as "upgrade", because being installed was the only thing checked.
    let resolved_version = npm_path
        .as_deref()
        .and_then(|path| read_published_version(path, &package_spec, network_profile).ok());
    let installed_version = installation.version.as_deref().map(extract_version);
    let up_to_date = match (installed_version.as_deref(), resolved_version.as_deref()) {
        (Some(installed), Some(resolved)) => installed == resolved,
        _ => false,
    };
    let action = if !installation.installed {
        "install"
    } else if up_to_date {
        "reinstall"
    } else {
        "upgrade"
    };

    let diagnostic = if !ready {
        if npm_path.is_some() {
            "已找到 npm，但版本检测失败；请先修复 Node.js/npm 环境。".into()
        } else {
            "未检测到 npm；请先安装 Node.js 与 npm。".into()
        }
    } else if up_to_date {
        format!(
            "{} 已是最新版本 {}，无需升级。如需修复安装可继续执行。",
            definition.display_name,
            resolved_version.as_deref().unwrap_or_default()
        )
    } else {
        match (&resolved_version, action) {
            (Some(resolved), "upgrade") => format!(
                "可将 {} 从 {} 升级到 {}。",
                definition.display_name,
                installed_version.as_deref().unwrap_or("未知版本"),
                resolved
            ),
            (Some(resolved), _) => {
                format!("可安装 {} {}。", definition.display_name, resolved)
            }
            (None, _) => format!(
                "已检测到 npm {}，可{} {}。（无法查询远端版本，可能是网络或代理问题）",
                npm_version.as_deref().unwrap_or_default(),
                if action == "install" {
                    "安装"
                } else {
                    "升级"
                },
                definition.display_name
            ),
        }
    };

    Ok(CliOperationPlan {
        agent_type: definition.agent_type.into(),
        display_name: definition.display_name.into(),
        package_name: package_name.into(),
        target_version,
        installer: NPM_INSTALLER.into(),
        supports_version: true,
        package_spec: package_spec.clone(),
        action: action.into(),
        current_version: installation.version,
        resolved_version,
        up_to_date,
        npm_path: npm_path.map(|path| path.to_string_lossy().into_owned()),
        npm_version,
        command_preview: format!(
            "npm {}",
            npm_install_arguments(package_name, &package_spec).join(" ")
        ),
        network_profile_id: network_profile.map(|profile| profile.id.clone()),
        network_profile_name: network_profile.map(|profile| profile.name.clone()),
        npm_registry: network_profile.and_then(|profile| profile.npm_registry.clone()),
        ready,
        diagnostic,
    })
}

/// A vendor install or update always fetches the current release rather than a pinned version.
fn build_script_plan_for_installation(
    definition: &CliDefinition,
    script: ScriptInstaller,
    installation: AgentInstallation,
) -> CliOperationPlan {
    let shell_ready = find_script_shell().is_some();
    let native_update = installation.installed && script.update_command.is_some();
    let download_ready = cfg!(windows) || native_update || command_on_path("curl").is_some();
    let action = if native_update {
        "upgrade"
    } else if installation.installed {
        "reinstall"
    } else {
        "install"
    };
    let directory = script.directory();
    let shown = directory
        .as_deref()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|| script.directory_label.to_owned());

    let source = if native_update {
        installation.executable_path.as_deref().unwrap_or_default()
    } else {
        script.url
    };
    let ready = shell_ready && download_ready && !source.is_empty();
    let diagnostic = if native_update && source.is_empty() {
        "未找到已安装 CLI 的执行路径，无法运行官方升级命令。".into()
    } else if !shell_ready {
        format!("未找到 {SCRIPT_SHELL_LABEL}，无法运行官方安装脚本。")
    } else if !download_ready {
        "未找到 curl，无法下载官方安装脚本。".into()
    } else if native_update {
        format!("将从 {} 官方发布源直接下载校验并更新到最新版本（支持断点续传，无自动超时）。完成后请重启正在运行的 CLI。", definition.display_name)
    } else {
        let elsewhere = installs_elsewhere(&installation, directory.as_deref());
        let base = format!(
            "将运行 {} 的官方安装脚本，安装当前发布的版本到 {shown}。",
            definition.display_name
        );
        if elsewhere {
            // Two copies on one machine differ in version, and PATH decides which one runs.
            format!("{base} 当前检测到的是另一处安装（{}），安装后机器上会有两份，实际运行哪一份由 PATH 决定。",
                installation.executable_path.as_deref().unwrap_or("未知路径"))
        } else {
            base
        }
    };

    CliOperationPlan {
        agent_type: definition.agent_type.into(),
        display_name: definition.display_name.into(),
        package_name: String::new(),
        target_version: SCRIPT_TARGET_VERSION.into(),
        installer: SCRIPT_INSTALLER.into(),
        supports_version: false,
        package_spec: source.into(),
        action: action.into(),
        current_version: installation.version,
        // The script does not say what it is about to install, so there is no version to compare.
        resolved_version: None,
        up_to_date: false,
        npm_path: None,
        npm_version: None,
        command_preview: vendor_command_preview(script, source, action),
        network_profile_id: None,
        network_profile_name: None,
        npm_registry: None,
        ready,
        diagnostic,
    }
}

/// Whether the CLI already on the machine sits somewhere the script will not replace.
///
/// Installing the vendor's build beside an npm one leaves two executables of different versions,
/// and which of them runs comes down to PATH order — worth saying before the user commits to it.
fn installs_elsewhere(installation: &AgentInstallation, directory: Option<&Path>) -> bool {
    let (Some(existing), Some(directory)) = (installation.executable_path.as_deref(), directory)
    else {
        return false;
    };
    !Path::new(existing).starts_with(directory)
}

fn emit_output(
    on_output: &Option<CliOutputCallback>,
    agent_type: &str,
    stream: &str,
    text: impl Into<String>,
) {
    let text = text.into();
    if text.is_empty() {
        return;
    }
    if let Some(callback) = on_output {
        callback(CliOperationOutputEvent {
            agent_type: agent_type.to_owned(),
            stream: stream.to_owned(),
            text,
        });
    }
}

pub fn execute_operation(
    plan: CliOperationPlan,
    environment: HashMap<String, String>,
    cancel: Arc<AtomicBool>,
    on_output: Option<CliOutputCallback>,
) -> Result<CliOperationResult, String> {
    if !plan.ready {
        return Err(plan.diagnostic.clone());
    }
    if plan.installer == SCRIPT_INSTALLER {
        if plan.agent_type == "antigravity" {
            return execute_antigravity_operation(plan, environment, cancel, on_output);
        }
        return execute_vendor_operation(plan, environment, cancel, on_output);
    }
    let npm_path = plan
        .npm_path
        .as_deref()
        .map(PathBuf::from)
        .ok_or_else(|| "安装计划缺少 npm 路径。".to_owned())?;
    let started = Instant::now();
    let agent_type = plan.agent_type.clone();

    emit_output(
        &on_output,
        &agent_type,
        "status",
        "正在从 npm registry 校验目标版本（不会自动超时，可随时手动停止）...",
    );
    emit_output(
        &on_output,
        &agent_type,
        "command",
        format!("npm view {} version --json", plan.package_spec),
    );
    let preflight = run_npm_command_streaming(
        &npm_path,
        &["view", &plan.package_spec, "version", "--json"],
        &environment,
        None,
        Some(&cancel),
        on_output.as_ref(),
        &agent_type,
    )?;
    if preflight.cancelled {
        return Ok(cancelled_result(
            plan,
            preflight.stdout,
            preflight.stderr,
            started,
        ));
    }
    if !preflight.success {
        return Ok(failed_result(
            plan,
            preflight.stdout,
            preflight.stderr,
            started,
            "无法从配置的 npm registry 解析目标版本，未修改现有 CLI。",
        ));
    }

    emit_output(
        &on_output,
        &agent_type,
        "status",
        "正在执行 npm 全局安装，请耐心等待（不会自动超时，可随时手动停止）...",
    );
    emit_output(&on_output, &agent_type, "command", &plan.command_preview);
    let install_args = npm_install_arguments(&plan.package_name, &plan.package_spec);
    let install_arg_refs = install_args.iter().map(String::as_str).collect::<Vec<_>>();
    let install = run_npm_command_streaming(
        &npm_path,
        &install_arg_refs,
        &environment,
        None,
        Some(&cancel),
        on_output.as_ref(),
        &agent_type,
    )?;
    if install.cancelled {
        return Ok(cancelled_result(
            plan,
            install.stdout,
            install.stderr,
            started,
        ));
    }
    if !install.success {
        return Ok(failed_result_with_rollback(
            plan,
            install.stdout,
            install.stderr,
            started,
            &npm_path,
            &environment,
            &cancel,
            on_output.as_ref(),
            "npm 安装或升级失败。",
        ));
    }

    emit_output(
        &on_output,
        &agent_type,
        "status",
        "安装命令已完成，正在验证 CLI 状态...",
    );
    let installation = detect_agent(&plan.agent_type)?;
    let success = installation.healthy;
    let diagnostic = if success {
        format!(
            "{}完成，已验证 {}。",
            if plan.action == "install" {
                "安装"
            } else {
                "升级"
            },
            installation.version.as_deref().unwrap_or("CLI 可正常执行")
        )
    } else {
        return Ok(failed_result_with_rollback(
            plan,
            install.stdout,
            install.stderr,
            started,
            &npm_path,
            &environment,
            &cancel,
            on_output.as_ref(),
            "npm 命令已完成，但 CLI 健康检查失败。",
        ));
    };

    emit_output(&on_output, &agent_type, "status", &diagnostic);
    Ok(CliOperationResult {
        success,
        cancelled: false,
        plan,
        installation,
        stdout: install.stdout,
        stderr: install.stderr,
        duration_ms: started.elapsed().as_millis(),
        diagnostic,
        rollback_attempted: false,
        rollback_succeeded: None,
        rollback_diagnostic: None,
    })
}

const ANTIGRAVITY_MANIFEST_BASE_URL: &str =
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

#[derive(Debug, Clone, Deserialize)]
struct AntigravityManifest {
    version: String,
    url: String,
    sha512: String,
}

enum DirectDownloadOutcome {
    Completed { bytes: u64 },
    Cancelled { downloaded: u64 },
    Failed(String),
}

fn antigravity_platform_name() -> Result<&'static str, String> {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        Ok("windows_amd64")
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        Ok("windows_arm64")
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        Ok("darwin_amd64")
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        Ok("darwin_arm64")
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        if Path::new("/lib/libc.musl-x86_64.so.1").exists() {
            Ok("linux_amd64_musl")
        } else {
            Ok("linux_amd64")
        }
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        if Path::new("/lib/libc.musl-aarch64.so.1").exists() {
            Ok("linux_arm64_musl")
        } else {
            Ok("linux_arm64")
        }
    }
    #[cfg(not(any(
        all(target_os = "windows", any(target_arch = "x86_64", target_arch = "aarch64")),
        all(target_os = "macos", any(target_arch = "x86_64", target_arch = "aarch64")),
        all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64"))
    )))]
    {
        Err("当前操作系统或 CPU 架构暂不支持直接下载 Antigravity CLI。".into())
    }
}

fn antigravity_staging_dir() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let root = env::var_os("LOCALAPPDATA")
            .ok_or_else(|| "无法确定 LOCALAPPDATA 目录。".to_owned())?;
        Ok(PathBuf::from(root).join("antigravity").join("staging"))
    }
    #[cfg(not(windows))]
    {
        let home = env::var_os("HOME").ok_or_else(|| "无法确定 HOME 目录。".to_owned())?;
        Ok(PathBuf::from(home)
            .join(".cache")
            .join("antigravity")
            .join("staging"))
    }
}

fn build_antigravity_http_client(
    environment: &HashMap<String, String>,
    allow_system_proxy: bool,
) -> Result<reqwest::Client, String> {
    // Only bound the TCP/TLS connect phase; never set a total body download timeout so large
    // (~235 MB) Antigravity binaries finish cleanly on slow links without `context deadline exceeded`.
    let mut builder = reqwest::Client::builder().connect_timeout(Duration::from_secs(30));

    let mut env_https = environment
        .get("HTTPS_PROXY")
        .or_else(|| environment.get("https_proxy"))
        .or_else(|| environment.get("ALL_PROXY"))
        .or_else(|| environment.get("all_proxy"))
        .cloned();
    let mut env_http = environment
        .get("HTTP_PROXY")
        .or_else(|| environment.get("http_proxy"))
        .or_else(|| environment.get("ALL_PROXY"))
        .or_else(|| environment.get("all_proxy"))
        .cloned();
    let mut env_no_proxy = environment
        .get("NO_PROXY")
        .or_else(|| environment.get("no_proxy"))
        .cloned();

    if allow_system_proxy && env_https.is_none() && env_http.is_none() {
        if let Ok(discovered) = crate::system_proxy::discover() {
            env_https = discovered.https_proxy.or_else(|| discovered.all_proxy.clone());
            env_http = discovered.http_proxy.or(discovered.all_proxy);
            if env_no_proxy.is_none() {
                env_no_proxy = discovered.no_proxy;
            }
        }
    }

    if !allow_system_proxy {
        builder = builder.no_proxy();
    } else if env_https.is_some() || env_http.is_some() {
        let bypass = env_no_proxy
            .as_deref()
            .and_then(reqwest::NoProxy::from_string)
            .or_else(reqwest::NoProxy::from_env);
        if let Some(url) = env_http {
            let proxy = reqwest::Proxy::http(&url)
                .map_err(|error| format!("HTTP 代理地址无效（{url}）：{error}"))?;
            builder = builder.proxy(proxy.no_proxy(bypass.clone()));
        }
        if let Some(url) = env_https {
            let proxy = reqwest::Proxy::https(&url)
                .map_err(|error| format!("HTTPS 代理地址无效（{url}）：{error}"))?;
            builder = builder.proxy(proxy.no_proxy(bypass));
        }
    }

    builder
        .build()
        .map_err(|error| format!("无法初始化下载客户端：{error}"))
}

fn sha512_file_hex(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("无法打开已下载文件进行校验：{error}"))?;
    let mut hasher = Sha512::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| format!("读取已下载文件失败：{error}"))?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

fn format_mb(bytes: u64) -> String {
    format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
}

fn format_speed(bytes_per_sec: f64) -> String {
    if bytes_per_sec >= 1024.0 * 1024.0 {
        format!("{:.2} MB/s", bytes_per_sec / (1024.0 * 1024.0))
    } else if bytes_per_sec >= 1024.0 {
        format!("{:.0} KB/s", bytes_per_sec / 1024.0)
    } else {
        format!("{:.0} B/s", bytes_per_sec.max(0.0))
    }
}

async fn run_cancellable<F, T>(cancel: &AtomicBool, future: F) -> Option<T>
where
    F: std::future::Future<Output = T>,
{
    if cancel.load(Ordering::Acquire) {
        return None;
    }
    tokio::pin!(future);
    let mut ticker = tokio::time::interval(Duration::from_millis(120));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            output = &mut future => return Some(output),
            _ = ticker.tick() => {
                if cancel.load(Ordering::Acquire) {
                    return None;
                }
            }
        }
    }
}

async fn fetch_antigravity_manifest(
    client: &reqwest::Client,
    manifest_url: &str,
    cancel: &AtomicBool,
) -> Result<Option<AntigravityManifest>, String> {
    let Some(response) = run_cancellable(cancel, client.get(manifest_url).send()).await else {
        return Ok(None);
    };
    let response = response.map_err(|error| format!("无法连接 Antigravity 官方发布源：{error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Antigravity 官方发布源返回异常状态码：{}",
            response.status()
        ));
    }
    let Some(manifest) = run_cancellable(cancel, response.json::<AntigravityManifest>()).await
    else {
        return Ok(None);
    };
    let manifest = manifest.map_err(|error| format!("解析 Antigravity 版本清单失败：{error}"))?;
    if manifest.version.trim().is_empty()
        || manifest.url.trim().is_empty()
        || manifest.sha512.trim().len() != 128
    {
        return Err("Antigravity 版本清单缺少版本、下载地址或 SHA-512 校验值。".into());
    }
    Ok(Some(manifest))
}

/// Downloads an Antigravity release payload with HTTP Range resume, live progress streaming,
/// instant cancellation (preserving `.part` for the next retry), and official SHA-512 verification.
async fn download_file_resumable(
    client: &reqwest::Client,
    url: &str,
    version: &str,
    expected_sha512: &str,
    part_path: &Path,
    cancel: &AtomicBool,
    on_output: &Option<CliOutputCallback>,
) -> DirectDownloadOutcome {
    if let Some(parent) = part_path.parent() {
        if let Err(error) = fs::create_dir_all(parent) {
            return DirectDownloadOutcome::Failed(format!("无法创建下载缓存目录：{error}"));
        }
    }

    let expected_hex = expected_sha512.trim().to_ascii_lowercase();
    let mut existing_bytes = fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);

    // If a previous run already finished writing every byte before an interrupted verification,
    // accept the verified file immediately without hitting the network again.
    if existing_bytes > 0 && sha512_file_hex(part_path).ok().as_deref() == Some(expected_hex.as_str())
    {
        emit_output(
            on_output,
            "antigravity",
            "stdout",
            format!("✓ 检测到完整缓存（{}），SHA-512 校验通过。", format_mb(existing_bytes)),
        );
        return DirectDownloadOutcome::Completed {
            bytes: existing_bytes,
        };
    }

    let mut request = client.get(url);
    if existing_bytes > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={existing_bytes}-"));
        emit_output(
            on_output,
            "antigravity",
            "status",
            format!(
                "检测到已下载的断点缓存（{}），正在续传 Antigravity {version}...",
                format_mb(existing_bytes)
            ),
        );
    }

    let Some(response_res) = run_cancellable(cancel, request.send()).await else {
        return DirectDownloadOutcome::Cancelled {
            downloaded: existing_bytes,
        };
    };
    let mut response = match response_res {
        Ok(response) => response,
        Err(error) => {
            return DirectDownloadOutcome::Failed(format!(
                "下载 Antigravity 失败：{error}（已保留 {} 断点缓存，可直接重试续传）",
                format_mb(existing_bytes)
            ));
        }
    };

    // Stale or oversized `.part` file causes HTTP 416; clear it and restart cleanly from byte 0.
    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing_bytes > 0 {
        let _ = fs::remove_file(part_path);
        existing_bytes = 0;
        let Some(retry_res) = run_cancellable(cancel, client.get(url).send()).await else {
            return DirectDownloadOutcome::Cancelled { downloaded: 0 };
        };
        response = match retry_res {
            Ok(resp) => resp,
            Err(error) => {
                return DirectDownloadOutcome::Failed(format!("重新开始下载 Antigravity 失败：{error}"));
            }
        };
    }

    if !response.status().is_success() {
        return DirectDownloadOutcome::Failed(format!(
            "下载服务器返回异常状态码：{}",
            response.status()
        ));
    }

    let resuming = response.status() == reqwest::StatusCode::PARTIAL_CONTENT && existing_bytes > 0;
    let start_offset = if resuming { existing_bytes } else { 0 };
    let total_bytes = response.content_length().map(|len| start_offset + len);

    let mut file = match if resuming {
        OpenOptions::new().create(true).append(true).open(part_path)
    } else {
        File::create(part_path)
    } {
        Ok(file) => file,
        Err(error) => {
            return DirectDownloadOutcome::Failed(format!("无法写入下载缓存文件：{error}"));
        }
    };

    let mut downloaded = start_offset;
    let transfer_started = Instant::now();
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    loop {
        let Some(chunk_res) = run_cancellable(cancel, response.chunk()).await else {
            let _ = file.flush();
            return DirectDownloadOutcome::Cancelled { downloaded };
        };
        match chunk_res {
            Ok(Some(chunk)) => {
                if let Err(error) = file.write_all(&chunk) {
                    let _ = file.flush();
                    return DirectDownloadOutcome::Failed(format!("写入下载缓存失败：{error}"));
                }
                downloaded += chunk.len() as u64;
                if last_emit.elapsed() >= Duration::from_millis(350) {
                    let elapsed_secs = transfer_started.elapsed().as_secs_f64().max(0.001);
                    let speed = (downloaded.saturating_sub(start_offset)) as f64 / elapsed_secs;
                    let progress = match total_bytes {
                        Some(total) if total > 0 => {
                            let pct = ((downloaded as f64 / total as f64) * 100.0).min(100.0);
                            format!(
                                "\r正在下载 Antigravity {version}: {} / {} ({pct:.1}%) · {}",
                                format_mb(downloaded),
                                format_mb(total),
                                format_speed(speed)
                            )
                        }
                        _ => format!(
                            "\r正在下载 Antigravity {version}: {} · {}",
                            format_mb(downloaded),
                            format_speed(speed)
                        ),
                    };
                    emit_output(on_output, "antigravity", "stdout", progress);
                    last_emit = Instant::now();
                }
            }
            Ok(None) => break,
            Err(error) => {
                let _ = file.flush();
                return DirectDownloadOutcome::Failed(format!(
                    "下载中途中断：{error}（已保留 {} 断点缓存，点击「重试」可从断点继续下载）",
                    format_mb(downloaded)
                ));
            }
        }
    }

    if let Err(error) = file.flush() {
        return DirectDownloadOutcome::Failed(format!("刷新下载缓存失败：{error}"));
    }
    drop(file);

    emit_output(
        on_output,
        "antigravity",
        "stdout",
        format!("\r正在下载 Antigravity {version}: {} (100%)\n", format_mb(downloaded)),
    );
    emit_output(on_output, "antigravity", "status", "正在校验 SHA-512 完整性...");
    match sha512_file_hex(part_path) {
        Ok(actual) if actual == expected_hex => {
            emit_output(
                on_output,
                "antigravity",
                "stdout",
                "✓ 下载完成，SHA-512 校验通过。\n",
            );
            DirectDownloadOutcome::Completed { bytes: downloaded }
        }
        Ok(_) => {
            let _ = fs::remove_file(part_path);
            DirectDownloadOutcome::Failed(
                "下载文件 SHA-512 校验不匹配，已清理损坏缓存，请点击「重试」重新下载。".into(),
            )
        }
        Err(error) => DirectDownloadOutcome::Failed(error),
    }
}

fn install_antigravity_binary(
    part_path: &Path,
    download_url: &str,
    target_path: &Path,
) -> Result<(), String> {
    let target_dir = target_path
        .parent()
        .ok_or_else(|| "无法确定 Antigravity 安装目录。".to_owned())?;
    fs::create_dir_all(target_dir)
        .map_err(|error| format!("无法创建安装目录 {}：{error}", target_dir.display()))?;

    let staged_new = target_dir.join(if cfg!(windows) {
        "agy.exe.new"
    } else {
        "agy.new"
    });
    let _ = fs::remove_file(&staged_new);

    if download_url.contains(".tar.gz") {
        let archive_file =
            File::open(part_path).map_err(|error| format!("无法打开安装包归档：{error}"))?;
        let decoder = flate2::read::GzDecoder::new(archive_file);
        let mut archive = tar::Archive::new(decoder);
        let mut extracted = false;
        for entry in archive
            .entries()
            .map_err(|error| format!("解析 tar.gz 归档失败：{error}"))?
        {
            let mut entry = entry.map_err(|error| format!("读取归档条目失败：{error}"))?;
            let path = entry
                .path()
                .map_err(|error| format!("读取归档路径失败：{error}"))?;
            if path.file_name().and_then(|name| name.to_str()) == Some("antigravity") {
                entry
                    .unpack(&staged_new)
                    .map_err(|error| format!("解压 Antigravity 可执行文件失败：{error}"))?;
                extracted = true;
                break;
            }
        }
        if !extracted {
            return Err("安装包归档中未找到 antigravity 可执行文件。".into());
        }
    } else {
        fs::copy(part_path, &staged_new)
            .map_err(|error| format!("复制 Antigravity 到安装目录失败：{error}"))?;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&staged_new, fs::Permissions::from_mode(0o755));
    }

    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("xattr")
            .args(["-d", "com.apple.quarantine"])
            .arg(&staged_new)
            .output();
    }

    #[cfg(windows)]
    {
        // Windows refuses overwriting a running executable directly, but allows renaming it
        // aside so the new binary can take its place immediately.
        let backup = target_dir.join("agy.exe.old");
        let _ = fs::remove_file(&backup);
        if target_path.exists() {
            if let Err(rename_err) = fs::rename(target_path, &backup) {
                let _ = fs::remove_file(&staged_new);
                return Err(format!(
                    "无法替换 {}（文件可能被运行中的 agy 占用，请关闭相关终端后重试）：{rename_err}",
                    target_path.display()
                ));
            }
        }
        if let Err(install_err) = fs::rename(&staged_new, target_path) {
            let _ = fs::rename(&backup, target_path);
            let _ = fs::remove_file(&staged_new);
            return Err(format!(
                "无法写入 {}：{install_err}",
                target_path.display()
            ));
        }
        let _ = fs::remove_file(&backup);
    }

    #[cfg(not(windows))]
    {
        fs::rename(&staged_new, target_path).map_err(|error| {
            let _ = fs::remove_file(&staged_new);
            format!("无法替换 {}：{error}", target_path.display())
        })?;
    }

    Ok(())
}

/// Installs or updates Antigravity directly from Google's official release manifest with
/// resumable streaming downloads, SHA-512 verification, and zero total download timeout.
///
/// Running `agy update` directly hits Go's hardcoded `http.Client.Timeout` inside `auto_updater.go`
/// when downloading the ~235 MB binary over slow connections.
fn execute_antigravity_operation(
    plan: CliOperationPlan,
    environment: HashMap<String, String>,
    cancel: Arc<AtomicBool>,
    on_output: Option<CliOutputCallback>,
) -> Result<CliOperationResult, String> {
    let started = Instant::now();
    let script = definition("antigravity")?
        .script
        .ok_or_else(|| "Antigravity 缺少官方安装配置。".to_owned())?;
    let platform = antigravity_platform_name()?;
    let manifest_url = format!("{ANTIGRAVITY_MANIFEST_BASE_URL}/{platform}.json");
    let client = build_antigravity_http_client(&environment, true)?;

    emit_output(
        &on_output,
        "antigravity",
        "status",
        "正在从 Antigravity 官方发布源查询最新版本（支持断点续传，无自动超时，可随时手动停止）...",
    );
    emit_output(
        &on_output,
        "antigravity",
        "command",
        format!("GET {manifest_url}"),
    );

    let handle = tokio::runtime::Handle::current();
    let manifest = match handle.block_on(fetch_antigravity_manifest(&client, &manifest_url, &cancel))
    {
        Ok(Some(manifest)) => manifest,
        Ok(None) => {
            return Ok(cancelled_result(
                plan,
                String::new(),
                "已手动停止该操作。".into(),
                started,
            ));
        }
        Err(error) => {
            return Ok(failed_result(
                plan,
                String::new(),
                error.clone(),
                started,
                &error,
            ));
        }
    };

    emit_output(
        &on_output,
        "antigravity",
        "stdout",
        format!("官方最新版本：{}\n", manifest.version),
    );

    let current_bare = plan.current_version.as_deref().map(extract_version);
    if plan.action == "upgrade" && current_bare.as_deref() == Some(manifest.version.as_str()) {
        let installation = detect_agent("antigravity")?;
        let diagnostic = format!("Antigravity 已是最新版本 {}，无需重复下载。", manifest.version);
        emit_output(&on_output, "antigravity", "status", &diagnostic);
        return Ok(CliOperationResult {
            success: true,
            cancelled: false,
            plan,
            installation,
            stdout: format!("官方最新版本：{}\n{diagnostic}", manifest.version),
            stderr: String::new(),
            duration_ms: started.elapsed().as_millis(),
            diagnostic,
            rollback_attempted: false,
            rollback_succeeded: None,
            rollback_diagnostic: None,
        });
    }

    let staging_dir = antigravity_staging_dir()?;
    let ext = if manifest.url.contains(".tar.gz") {
        ".tar.gz"
    } else if cfg!(windows) {
        ".exe"
    } else {
        ""
    };
    let safe_version: String = manifest
        .version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    let part_path = staging_dir.join(format!("agy-{safe_version}{ext}.part"));

    emit_output(
        &on_output,
        "antigravity",
        "command",
        format!("GET {}", manifest.url),
    );

    match handle.block_on(download_file_resumable(
        &client,
        &manifest.url,
        &manifest.version,
        &manifest.sha512,
        &part_path,
        &cancel,
        &on_output,
    )) {
        DirectDownloadOutcome::Completed { bytes } => {
            let default_dir = script
                .directory()
                .ok_or_else(|| "无法确定 Antigravity 默认安装目录。".to_owned())?;
            let binary_name = if cfg!(windows) { "agy.exe" } else { "agy" };
            let target_path = if plan.action == "upgrade" && !plan.package_spec.trim().is_empty() {
                PathBuf::from(&plan.package_spec)
            } else {
                default_dir.join(binary_name)
            };

            emit_output(
                &on_output,
                "antigravity",
                "status",
                format!("正在安装到 {}...", target_path.display()),
            );
            if let Err(error) = install_antigravity_binary(&part_path, &manifest.url, &target_path) {
                return Ok(failed_result(
                    plan,
                    format!("已下载 {}（{}），SHA-512 校验通过。", manifest.version, format_mb(bytes)),
                    error.clone(),
                    started,
                    &error,
                ));
            }
            let _ = fs::remove_file(&part_path);

            // Mirror the official installer's post-install setup handoff (`agy install`), absorbing
            // non-fatal setup warnings just like install.ps1 / install.sh do.
            emit_output(
                &on_output,
                "antigravity",
                "status",
                "正在配置环境变量与 CLI 环境...",
            );
            let mut setup_cmd = Command::new(&target_path);
            setup_cmd.arg("install").envs(&environment);
            if let Some(parent) = target_path.parent() {
                if parent != default_dir {
                    setup_cmd.arg("--dir").arg(parent);
                }
            }
            let _ = run_command_streaming(
                setup_cmd,
                "agy",
                Some(Duration::from_secs(30)),
                Some(&cancel),
                on_output.as_ref(),
                "antigravity",
            );

            emit_output(
                &on_output,
                "antigravity",
                "status",
                "正在验证 Antigravity CLI 状态...",
            );
            let installation = detect_agent("antigravity")?;
            if !installation.healthy {
                return Ok(failed_result(
                    plan,
                    format!("已安装 {} 到 {}", manifest.version, target_path.display()),
                    installation.diagnostic.clone(),
                    started,
                    "文件已写入，但 Antigravity CLI 健康检查失败。",
                ));
            }
            let diagnostic = format!(
                "{}完成，已验证 {}。{}",
                if plan.action == "upgrade" {
                    "升级"
                } else {
                    "安装"
                },
                installation.version.as_deref().unwrap_or(&manifest.version),
                if plan.action == "upgrade" {
                    "请重启正在运行的 CLI 以使用新版本。"
                } else {
                    ""
                }
            );
            emit_output(&on_output, "antigravity", "status", &diagnostic);
            Ok(CliOperationResult {
                success: true,
                cancelled: false,
                plan,
                installation,
                stdout: format!(
                    "已下载并验证 Antigravity {}（{}），安装路径：{}",
                    manifest.version,
                    format_mb(bytes),
                    target_path.display()
                ),
                stderr: String::new(),
                duration_ms: started.elapsed().as_millis(),
                diagnostic,
                rollback_attempted: false,
                rollback_succeeded: None,
                rollback_diagnostic: None,
            })
        }
        DirectDownloadOutcome::Cancelled { downloaded } => {
            let note = if downloaded > 0 {
                format!(
                    "已手动停止下载（已保留 {} 断点缓存，下次重试将继续下载）。",
                    format_mb(downloaded)
                )
            } else {
                "已手动停止该操作。".into()
            };
            emit_output(&on_output, "antigravity", "status", &note);
            Ok(cancelled_result(plan, String::new(), note, started))
        }
        DirectDownloadOutcome::Failed(error) => Ok(failed_result(
            plan,
            String::new(),
            error.clone(),
            started,
            &error,
        )),
    }
}

/// Runs the vendor's installer or native updater and checks the CLI afterwards.
///
/// Nothing is rolled back on failure: the vendor owns replacement of its binary, so a failed
/// run is reported with its output and the installation is detected again.
fn execute_vendor_operation(
    plan: CliOperationPlan,
    environment: HashMap<String, String>,
    cancel: Arc<AtomicBool>,
    on_output: Option<CliOutputCallback>,
) -> Result<CliOperationResult, String> {
    let Some(shell) = find_script_shell() else {
        return Err(format!(
            "未找到 {SCRIPT_SHELL_LABEL}，无法运行官方安装脚本。"
        ));
    };
    let script = definition(&plan.agent_type)?
        .script
        .ok_or_else(|| format!("{} 没有官方安装脚本。", plan.display_name))?;
    let started = Instant::now();
    let native_update = plan.action == "upgrade" && script.update_command.is_some();
    #[cfg(unix)]
    if !native_update && command_on_path("curl").is_none() {
        return Err("未找到 curl，无法下载官方安装脚本。".into());
    }

    let agent_type = plan.agent_type.clone();
    emit_output(
        &on_output,
        &agent_type,
        "status",
        if native_update {
            "正在运行官方升级命令，请耐心等待（不会自动超时，可随时手动停止）..."
        } else {
            "正在运行官方安装脚本，请耐心等待（不会自动超时，可随时手动停止）..."
        },
    );
    emit_output(&on_output, &agent_type, "command", &plan.command_preview);

    let expression = vendor_expression(script, &plan.package_spec, &plan.action);
    let mut command = Command::new(shell);
    #[cfg(windows)]
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        &expression,
    ]);
    #[cfg(unix)]
    command.args(["-o", "pipefail", "-c", &expression]);
    command
        .envs(&environment)
        // Last, so a script that must not stop to ask cannot be overridden by the proxy
        // environment carrying the same name.
        .envs(script.environment.iter().copied());
    let install = run_command_streaming(
        command,
        SCRIPT_SHELL_LABEL,
        None,
        Some(&cancel),
        on_output.as_ref(),
        &agent_type,
    )?;
    if install.cancelled {
        return Ok(cancelled_result(
            plan,
            install.stdout,
            install.stderr,
            started,
        ));
    }
    if !install.success {
        return Ok(failed_result(
            plan,
            install.stdout,
            install.stderr,
            started,
            if native_update {
                "官方升级命令执行失败。"
            } else {
                "官方安装脚本执行失败。"
            },
        ));
    }

    emit_output(
        &on_output,
        &agent_type,
        "status",
        "命令执行完成，正在验证 CLI 状态...",
    );
    let installation = detect_agent(&plan.agent_type)?;
    if !installation.healthy {
        return Ok(failed_result(
            plan,
            install.stdout,
            install.stderr,
            started,
            if native_update {
                "升级命令已完成，但 CLI 健康检查失败。"
            } else {
                "安装脚本已完成，但 CLI 健康检查失败。"
            },
        ));
    }

    let diagnostic = format!(
        "{}完成，已验证 {}。{}",
        if native_update {
            "升级检查"
        } else {
            "安装"
        },
        installation.version.as_deref().unwrap_or("CLI 可正常执行"),
        if native_update {
            "请重启正在运行的 CLI 以使用当前版本。"
        } else {
            ""
        }
    );
    emit_output(&on_output, &agent_type, "status", &diagnostic);
    Ok(CliOperationResult {
        success: true,
        cancelled: false,
        plan,
        installation,
        stdout: install.stdout,
        stderr: install.stderr,
        duration_ms: started.elapsed().as_millis(),
        diagnostic,
        rollback_attempted: false,
        rollback_succeeded: None,
        rollback_diagnostic: None,
    })
}

/// The one-liner the vendor documents, which downloads the script and runs it.
#[cfg(windows)]
fn script_expression(url: &str) -> String {
    format!("irm {url} | iex")
}

/// The same one-liner for macOS and Linux, where the vendors publish a shell script.
#[cfg(unix)]
fn script_expression(url: &str) -> String {
    format!("curl -fsSL {} | bash", shell_quote(url))
}

/// The whole command as the user sees it before confirming, shell included.
fn script_command_preview(url: &str) -> String {
    #[cfg(windows)]
    return format!(
        "powershell -NoProfile -ExecutionPolicy Bypass -Command \"{}\"",
        script_expression(url)
    );
    #[cfg(unix)]
    return format!(
        "bash -o pipefail -c {}",
        shell_quote(&script_expression(url))
    );
}

/// The existing Antigravity binary owns upgrades; its install script skips existing files.
fn vendor_expression(script: ScriptInstaller, source: &str, action: &str) -> String {
    if let Some(update_command) = script.update_command.filter(|_| action == "upgrade") {
        // Invoke the detected installation, even when PATH points at another copy.
        #[cfg(windows)]
        return format!(
            "& '{}' {update_command}; exit $LASTEXITCODE",
            source.replace('\'', "''")
        );
        #[cfg(unix)]
        format!("{} {update_command}", shell_quote(source))
    } else {
        script_expression(source)
    }
}

fn vendor_command_preview(script: ScriptInstaller, source: &str, action: &str) -> String {
    if action != "upgrade" || script.update_command.is_none() {
        return script_command_preview(source);
    }
    #[cfg(windows)]
    return format!(
        "powershell -NoProfile -ExecutionPolicy Bypass -Command \"{}\"",
        vendor_expression(script, source, action)
    );
    #[cfg(unix)]
    vendor_expression(script, source, action)
}

/// Bash preserves download failures through the vendor's curl-to-bash pipeline.
fn find_script_shell() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(root) = env::var_os("SystemRoot") {
            let path = PathBuf::from(root)
                .join("System32")
                .join("WindowsPowerShell")
                .join("v1.0")
                .join("powershell.exe");
            if path.is_file() {
                return Some(path);
            }
        }
        return command_on_path("powershell.exe");
    }
    #[cfg(unix)]
    {
        command_on_path("bash").or_else(|| {
            let path = PathBuf::from("/bin/bash");
            crate::platform::is_executable_file(&path).then_some(path)
        })
    }
}

fn command_on_path(name: &str) -> Option<PathBuf> {
    let search_path = env::var_os("PATH")?;
    env::split_paths(&search_path)
        .map(|directory| directory.join(name))
        .find(|path| crate::platform::is_executable_file(path))
}

#[allow(clippy::too_many_arguments)]
fn failed_result_with_rollback(
    plan: CliOperationPlan,
    stdout: String,
    stderr: String,
    started: Instant,
    npm_path: &Path,
    environment: &HashMap<String, String>,
    cancel: &AtomicBool,
    on_output: Option<&CliOutputCallback>,
    diagnostic: &str,
) -> CliOperationResult {
    let Some(package_spec) = rollback_package_spec(&plan) else {
        return failed_result(
            plan,
            stdout,
            stderr,
            started,
            &format!("{diagnostic} 安装前未检测到可回滚版本，请查看诊断。"),
        );
    };

    let rollback_args = npm_install_arguments(&plan.package_name, &package_spec);
    let rollback_arg_refs = rollback_args.iter().map(String::as_str).collect::<Vec<_>>();
    if let Some(callback) = on_output {
        callback(CliOperationOutputEvent {
            agent_type: plan.agent_type.clone(),
            stream: "status".into(),
            text: format!("正在尝试自动回滚到 {package_spec}..."),
        });
        callback(CliOperationOutputEvent {
            agent_type: plan.agent_type.clone(),
            stream: "command".into(),
            text: format!("npm {}", rollback_args.join(" ")),
        });
    }
    let rollback = run_npm_command_streaming(
        npm_path,
        &rollback_arg_refs,
        environment,
        None,
        Some(cancel),
        on_output,
        &plan.agent_type,
    );
    let (rollback_command_succeeded, rollback_cancelled, rollback_stdout, rollback_stderr) =
        match rollback {
            Ok(result) => (result.success, result.cancelled, result.stdout, result.stderr),
            Err(error) => (false, false, String::new(), error),
        };
    let installation = detect_agent(&plan.agent_type).unwrap_or_else(|error| AgentInstallation {
        agent_type: plan.agent_type.clone(),
        installed: false,
        executable_path: None,
        version: None,
        healthy: false,
        diagnostic: error,
    });
    let expected_version = plan
        .current_version
        .as_deref()
        .map(extract_version)
        .unwrap_or_default();
    let restored_version = installation.version.as_deref().map(extract_version);
    let rollback_succeeded = rollback_command_succeeded
        && installation.healthy
        && restored_version.as_deref() == Some(expected_version.as_str());
    let rollback_diagnostic = if rollback_cancelled {
        "自动回滚已手动停止。".into()
    } else if rollback_succeeded {
        format!("已自动恢复原版本 {expected_version}，并通过健康检查。")
    } else {
        format!(
            "自动回滚到 {expected_version} 失败；当前状态：{}",
            installation.diagnostic
        )
    };

    CliOperationResult {
        success: false,
        cancelled: rollback_cancelled,
        plan,
        installation,
        stdout: append_message(stdout, &rollback_stdout),
        stderr: append_message(stderr, &rollback_stderr),
        duration_ms: started.elapsed().as_millis(),
        diagnostic: format!("{diagnostic} {rollback_diagnostic}"),
        rollback_attempted: true,
        rollback_succeeded: Some(rollback_succeeded),
        rollback_diagnostic: Some(rollback_diagnostic),
    }
}

fn rollback_package_spec(plan: &CliOperationPlan) -> Option<String> {
    let version = plan
        .current_version
        .as_deref()
        .map(extract_version)
        .filter(|version| !version.trim().is_empty())?;
    Some(format!("{}@{version}", plan.package_name))
}

fn cancelled_result(
    plan: CliOperationPlan,
    stdout: String,
    stderr: String,
    started: Instant,
) -> CliOperationResult {
    let installation = detect_agent(&plan.agent_type).unwrap_or_else(|error| AgentInstallation {
        agent_type: plan.agent_type.clone(),
        installed: false,
        executable_path: None,
        version: None,
        healthy: false,
        diagnostic: error,
    });
    CliOperationResult {
        success: false,
        cancelled: true,
        plan,
        installation,
        stdout,
        stderr,
        duration_ms: started.elapsed().as_millis(),
        diagnostic: "已手动结束安装或更新操作，你可以随时重试。".into(),
        rollback_attempted: false,
        rollback_succeeded: None,
        rollback_diagnostic: None,
    }
}

fn failed_result(
    plan: CliOperationPlan,
    stdout: String,
    stderr: String,
    started: Instant,
    diagnostic: &str,
) -> CliOperationResult {
    let installation = detect_agent(&plan.agent_type).unwrap_or_else(|error| AgentInstallation {
        agent_type: plan.agent_type.clone(),
        installed: false,
        executable_path: None,
        version: None,
        healthy: false,
        diagnostic: error,
    });
    CliOperationResult {
        success: false,
        cancelled: false,
        plan,
        installation,
        stdout,
        stderr,
        duration_ms: started.elapsed().as_millis(),
        diagnostic: diagnostic.into(),
        rollback_attempted: false,
        rollback_succeeded: None,
        rollback_diagnostic: None,
    }
}

fn detect_agent(agent_type: &str) -> Result<AgentInstallation, String> {
    match agent_type {
        "amp" => AmpAdapter::new().detect().map_err(|error| error.to_string()),
        "claude" => ClaudeCodeAdapter::new()
            .detect()
            .map_err(|error| error.to_string()),
        "codex" => CodexCliAdapter::new()
            .detect()
            .map_err(|error| error.to_string()),
        "opencode" => OpenCodeAdapter::new()
            .detect()
            .map_err(|error| error.to_string()),
        "pi" => PiAdapter::new().detect().map_err(|error| error.to_string()),
        "grok" => GrokBuildAdapter::new()
            .detect()
            .map_err(|error| error.to_string()),
        "antigravity" => AntigravityAdapter::new()
            .detect()
            .map_err(|error| error.to_string()),
        "kimi" => KimiAdapter::new()
            .detect()
            .map_err(|error| error.to_string()),
        _ => Err(format!("不支持的 Agent CLI：{agent_type}")),
    }
}

fn normalize_target_version(value: Option<&str>) -> Result<String, String> {
    let value = value.unwrap_or("latest").trim();
    if value.is_empty() {
        return Ok("latest".into());
    }
    if value.len() > 64
        || !value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || ".-_".contains(character))
    {
        return Err("目标版本只能包含字母、数字、点、短横线和下划线。".into());
    }
    Ok(value.into())
}

fn find_npm_executable() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(configured) = env::var_os(NPM_OVERRIDE_ENV) {
        candidates.push(PathBuf::from(configured));
    }

    #[cfg(windows)]
    let command_names = ["npm.cmd", "npm.exe"];
    #[cfg(not(windows))]
    let command_names = ["npm"];

    if let Some(search_path) = env::var_os("PATH") {
        for directory in env::split_paths(&search_path) {
            for command_name in command_names {
                candidates.push(directory.join(command_name));
            }
        }
    }

    // A newly installed Node.js is not yet in an already-open desktop app's inherited PATH.
    #[cfg(windows)]
    for (root, suffix) in [
        ("ProgramFiles", "nodejs"),
        ("ProgramFiles(x86)", "nodejs"),
        ("LOCALAPPDATA", "Programs\\nodejs"),
        ("APPDATA", "npm"),
    ] {
        if let Some(root) = env::var_os(root) {
            candidates.push(PathBuf::from(root).join(suffix).join("npm.cmd"));
        }
    }

    candidates
        .into_iter()
        .find(|path| crate::platform::is_executable_file(path))
}

/// Asks the registry which version `package_spec` resolves to.
///
/// A dist-tag like `latest` says nothing about whether an upgrade is needed, so the concrete
/// version behind it has to be looked up before the plan can claim one is available.
fn read_published_version(
    npm_path: &Path,
    package_spec: &str,
    network_profile: Option<&NetworkProfile>,
) -> Result<String, String> {
    // The lookup goes through the same registry and proxy the install would use.
    let mut environment = HashMap::new();
    if let Some(profile) = network_profile {
        if let Ok(profile_environment) = crate::network::profile_environment(profile, None) {
            environment.extend(profile_environment);
        }
    }

    let result = run_npm_command(
        npm_path,
        &["view", package_spec, "version"],
        &environment,
        VERSION_TIMEOUT,
    )?;
    if !result.success {
        return Err(result.stderr);
    }
    // `npm view` prints one bare version for a single match, so the last non-empty line is it.
    let version = result
        .stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .next_back()
        .unwrap_or_default();
    if version.is_empty() {
        Err("npm 未返回可用的版本号。".into())
    } else {
        Ok(version.to_owned())
    }
}

/// Pulls the bare version out of a CLI's `--version` output.
///
/// The two CLIs place it differently — Claude prints `2.1.224 (Claude Code)` and Codex prints
/// `codex-cli 0.147.0` — so the first token that actually looks like a version is taken rather
/// than the first token. Getting this wrong makes every comparison fail and offers an upgrade
/// that is not needed.
fn extract_version(reported: &str) -> String {
    reported
        .split_whitespace()
        .map(|token| token.trim_start_matches('v'))
        .find(|token| {
            let mut characters = token.chars();
            characters
                .next()
                .is_some_and(|first| first.is_ascii_digit())
                && token
                    .chars()
                    .all(|character| character.is_ascii_digit() || ".-+".contains(character))
        })
        .unwrap_or_else(|| reported.trim())
        .to_owned()
}

fn read_npm_version(path: &Path) -> Result<String, String> {
    let result = run_npm_command(path, &["--version"], &HashMap::new(), VERSION_TIMEOUT)?;
    if !result.success {
        return Err(result.stderr);
    }
    let version = result.stdout.trim();
    if version.is_empty() {
        Err("npm 未返回版本号。".into())
    } else {
        Ok(version.into())
    }
}

struct CommandResult {
    success: bool,
    cancelled: bool,
    stdout: String,
    stderr: String,
}

fn run_npm_command(
    npm_path: &Path,
    arguments: &[&str],
    environment: &HashMap<String, String>,
    timeout: Duration,
) -> Result<CommandResult, String> {
    let mut command = npm_command(npm_path);
    command.args(arguments).envs(environment);
    run_command(command, "npm", timeout)
}

fn run_npm_command_streaming(
    npm_path: &Path,
    arguments: &[&str],
    environment: &HashMap<String, String>,
    timeout: Option<Duration>,
    cancel: Option<&AtomicBool>,
    on_output: Option<&CliOutputCallback>,
    agent_type: &str,
) -> Result<CommandResult, String> {
    let mut command = npm_command(npm_path);
    command.args(arguments).envs(environment);
    run_command_streaming(command, "npm", timeout, cancel, on_output, agent_type)
}

/// Runs one metadata/probe command with a bounded timeout.
fn run_command(
    command: Command,
    name: &str,
    timeout: Duration,
) -> Result<CommandResult, String> {
    run_command_streaming(command, name, Some(timeout), None, None, "")
}

/// Runs one installer command to completion, streaming stdout/stderr live as chunks arrive.
///
/// When `timeout` is `None`, the command never auto-times out and instead runs until completion or
/// until `cancel` is set by the user, at which point the entire process tree is terminated.
fn run_command_streaming(
    mut command: Command,
    name: &str,
    timeout: Option<Duration>,
    cancel: Option<&AtomicBool>,
    on_output: Option<&CliOutputCallback>,
    agent_type: &str,
) -> Result<CommandResult, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut command);
    crate::process::isolate_process_tree(&mut command);

    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动 {name}：{error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("无法捕获 {name} 标准输出。"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| format!("无法捕获 {name} 错误输出。"))?;
    let stdout_cb = on_output.cloned();
    let stderr_cb = on_output.cloned();
    let stdout_agent = agent_type.to_owned();
    let stderr_agent = agent_type.to_owned();
    let stdout_reader =
        thread::spawn(move || read_output_streaming(stdout, stdout_cb, stdout_agent, "stdout"));
    let stderr_reader =
        thread::spawn(move || read_output_streaming(stderr, stderr_cb, stderr_agent, "stderr"));
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("等待 {name} 退出失败：{error}"))?
        {
            break status;
        }
        if cancel.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            if let Some(callback) = on_output {
                callback(CliOperationOutputEvent {
                    agent_type: agent_type.to_owned(),
                    stream: "status".into(),
                    text: "收到停止指令，正在终止运行中的进程...".into(),
                });
            }
            terminate_process_tree(&mut child);
            let stdout = stdout_reader.join().unwrap_or_default();
            let stderr = stderr_reader.join().unwrap_or_default();
            return Ok(CommandResult {
                success: false,
                cancelled: true,
                stdout,
                stderr: append_message(stderr, "已手动停止该操作。"),
            });
        }
        if timeout.is_some_and(|limit| started.elapsed() >= limit) {
            terminate_process_tree(&mut child);
            let stdout = stdout_reader.join().unwrap_or_default();
            let stderr = stderr_reader.join().unwrap_or_default();
            return Ok(CommandResult {
                success: false,
                cancelled: false,
                stdout,
                stderr: append_message(stderr, &format!("{name} 操作超时，进程已终止。")),
            });
        }
        thread::sleep(Duration::from_millis(50));
    };

    #[cfg(unix)]
    terminate_process_tree(&mut child);
    Ok(CommandResult {
        success: status.success(),
        cancelled: false,
        stdout: stdout_reader.join().unwrap_or_default(),
        stderr: stderr_reader.join().unwrap_or_default(),
    })
}

fn npm_command(npm_path: &Path) -> Command {
    #[cfg(windows)]
    if npm_path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("cmd"))
    {
        let mut command = Command::new("cmd.exe");
        command.args(["/d", "/s", "/c", "call"]).arg(npm_path);
        return command;
    }

    Command::new(npm_path)
}

fn npm_install_arguments(package: &str, spec: &str) -> Vec<String> {
    let mut args = vec![
        "install".into(),
        "--global".into(),
        spec.into(),
        "--no-fund".into(),
        "--no-audit".into(),
    ];
    // These packages ship a placeholder until their postinstall copies the native binary.
    // Recent npm versions otherwise report success while skipping that script.
    if matches!(package, "@opencode/cli" | "@ampcode/cli") {
        args.push("--ignore-scripts=false".into());
        args.push(format!("--allow-scripts={package}"));
    }
    args
}

fn read_output_streaming(
    mut reader: impl Read,
    on_output: Option<CliOutputCallback>,
    agent_type: String,
    stream: &'static str,
) -> String {
    let mut captured = Vec::new();
    let mut pending_utf8 = Vec::new();
    let mut buffer = [0u8; 4096];

    loop {
        let count = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => count,
            Err(_) => break,
        };
        let slice = &buffer[..count];
        captured.extend_from_slice(slice);
        if captured.len() > MAX_CAPTURED_OUTPUT_BYTES {
            let drain = captured.len() - MAX_CAPTURED_OUTPUT_BYTES;
            captured.drain(..drain);
        }

        if let Some(callback) = on_output.as_ref() {
            pending_utf8.extend_from_slice(slice);
            let emitted = drain_complete_utf8(&mut pending_utf8);
            if !emitted.is_empty() {
                callback(CliOperationOutputEvent {
                    agent_type: agent_type.clone(),
                    stream: stream.to_owned(),
                    text: emitted,
                });
            }
        }
    }

    if let Some(callback) = on_output.as_ref() {
        if !pending_utf8.is_empty() {
            let tail = String::from_utf8_lossy(&pending_utf8).into_owned();
            if !tail.is_empty() {
                callback(CliOperationOutputEvent {
                    agent_type,
                    stream: stream.to_owned(),
                    text: tail,
                });
            }
        }
    }

    String::from_utf8_lossy(&captured).trim().to_owned()
}

/// Decodes as much valid UTF-8 as possible from `pending`, leaving only an incomplete trailing
/// multi-byte sequence (at most 3 bytes) for the next read chunk.
fn drain_complete_utf8(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(valid) => {
                out.push_str(valid);
                pending.clear();
                break;
            }
            Err(error) => {
                let valid_up_to = error.valid_up_to();
                if valid_up_to > 0 {
                    out.push_str(
                        std::str::from_utf8(&pending[..valid_up_to]).unwrap_or_default(),
                    );
                    pending.drain(..valid_up_to);
                }
                match error.error_len() {
                    Some(invalid_len) => {
                        out.push('\u{FFFD}');
                        pending.drain(..invalid_len);
                    }
                    None => {
                        // Incomplete multi-byte sequence at end of chunk; wait for more bytes.
                        break;
                    }
                }
            }
        }
    }
    out
}

fn append_message(value: String, message: &str) -> String {
    if value.is_empty() {
        message.into()
    } else {
        format!("{value}\n{message}")
    }
}

struct CliDefinition {
    agent_type: &'static str,
    display_name: &'static str,
    /// The npm package, for the CLIs published to one.
    package_name: Option<&'static str>,
    /// The vendor's Windows installer, for the CLIs that publish one.
    script: Option<ScriptInstaller>,
}

/// How an agent's CLI reaches the machine, for one operation.
///
/// The distinction runs through the whole operation: a published package can be pinned to a
/// version, checked against a registry and rolled back to the version that was there before,
/// while a vendor script installs whatever the vendor currently publishes.
enum Installer {
    /// A package installed globally with npm.
    Npm { package_name: &'static str },
    /// The vendor's own installer script.
    Script(ScriptInstaller),
}

/// One vendor's Windows installer script, as its own documentation gives it.
#[derive(Clone, Copy)]
struct ScriptInstaller {
    url: &'static str,
    /// An installed CLI may provide an updater instead of accepting another script install.
    update_command: Option<&'static str>,
    /// The environment variable naming the root the script installs under.
    directory_root: &'static str,
    /// The path below that root, and what the plan falls back to naming when it cannot resolve.
    directory_suffix: &'static str,
    directory_label: &'static str,
    /// What the script needs to run without stopping to ask; captured output is not a console.
    environment: &'static [(&'static str, &'static str)],
}

impl ScriptInstaller {
    /// Where the script will put the binary, resolved so the plan can name the real path.
    fn directory(&self) -> Option<PathBuf> {
        let root = env::var_os(self.directory_root)?;
        Some(PathBuf::from(root).join(self.directory_suffix))
    }
}

/// Codex asks before replacing an existing install; captured output already suppresses the
/// prompt, and this says so outright rather than relying on that.
/// Where the vendors' installers put a user-level binary, per platform.
const HOME_VARIABLE: &str = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
const LOCAL_BIN_SUFFIX: &str = if cfg!(windows) {
    ".local\\bin"
} else {
    ".local/bin"
};
const LOCAL_BIN_LABEL: &str = if cfg!(windows) {
    "%USERPROFILE%\\.local\\bin"
} else {
    "~/.local/bin"
};

const CODEX_NON_INTERACTIVE: &[(&str, &str)] = &[("CODEX_NON_INTERACTIVE", "1")];

fn definition(agent_type: &str) -> Result<CliDefinition, String> {
    match agent_type {
        "claude" => Ok(CliDefinition {
            agent_type: "claude",
            display_name: "Claude Code",
            package_name: Some("@anthropic-ai/claude-code"),
            script: Some(ScriptInstaller {
                url: if cfg!(windows) {
                    "https://claude.ai/install.ps1"
                } else {
                    "https://claude.ai/install.sh"
                },
                update_command: None,
                directory_root: HOME_VARIABLE,
                directory_suffix: LOCAL_BIN_SUFFIX,
                directory_label: LOCAL_BIN_LABEL,
                environment: &[],
            }),
        }),
        "codex" => Ok(CliDefinition {
            agent_type: "codex",
            display_name: "Codex CLI",
            package_name: Some("@openai/codex"),
            script: Some(ScriptInstaller {
                url: if cfg!(windows) {
                    "https://chatgpt.com/codex/install.ps1"
                } else {
                    "https://chatgpt.com/codex/install.sh"
                },
                update_command: None,
                // The Unix script installs next to Claude's, in `~/.local/bin`.
                directory_root: if cfg!(windows) {
                    "LOCALAPPDATA"
                } else {
                    HOME_VARIABLE
                },
                directory_suffix: if cfg!(windows) {
                    "Programs\\OpenAI\\Codex\\bin"
                } else {
                    LOCAL_BIN_SUFFIX
                },
                directory_label: if cfg!(windows) {
                    "%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin"
                } else {
                    LOCAL_BIN_LABEL
                },
                environment: CODEX_NON_INTERACTIVE,
            }),
        }),
        // OpenCode publishes no Windows installer script; its own documentation points at npm,
        // Chocolatey or WSL, so npm is the only way Termexo can offer here.
        "opencode" => Ok(CliDefinition {
            agent_type: "opencode",
            display_name: "OpenCode",
            package_name: Some("@opencode/cli"),
            script: None,
        }),
        "pi" => Ok(CliDefinition {
            agent_type: "pi",
            display_name: "Pi Agent",
            package_name: Some("@earendil-works/pi-coding-agent"),
            script: None,
        }),
        "grok" => Ok(CliDefinition {
            agent_type: "grok",
            display_name: "Grok Build",
            package_name: Some("@xai-official/grok"),
            script: None,
        }),
        "amp" => Ok(CliDefinition {
            agent_type: "amp",
            display_name: "Amp CLI",
            package_name: Some("@ampcode/cli"),
            script: None,
        }),
        "kimi" => Ok(CliDefinition {
            agent_type: "kimi",
            display_name: "Kimi Code",
            package_name: Some("@moonshot-ai/kimi-code"),
            script: Some(ScriptInstaller {
                url: if cfg!(windows) {
                    "https://code.kimi.com/kimi-code/install.ps1"
                } else {
                    "https://code.kimi.com/kimi-code/install.sh"
                },
                update_command: None,
                directory_root: HOME_VARIABLE,
                directory_suffix: LOCAL_BIN_SUFFIX,
                directory_label: LOCAL_BIN_LABEL,
                environment: &[],
            }),
        }),
        "antigravity" => Ok(CliDefinition {
            agent_type: "antigravity",
            display_name: "Antigravity",
            package_name: None,
            script: Some(ScriptInstaller {
                url: if cfg!(windows) {
                    "https://antigravity.google/cli/install.ps1"
                } else {
                    "https://antigravity.google/cli/install.sh"
                },
                update_command: Some("update"),
                directory_root: if cfg!(windows) {
                    "LOCALAPPDATA"
                } else {
                    HOME_VARIABLE
                },
                directory_suffix: if cfg!(windows) {
                    "agy\\bin"
                } else {
                    LOCAL_BIN_SUFFIX
                },
                directory_label: if cfg!(windows) {
                    "%LOCALAPPDATA%\\agy\\bin"
                } else {
                    LOCAL_BIN_LABEL
                },
                environment: &[],
            }),
        }),
        _ => Err(format!("不支持的 Agent CLI：{agent_type}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn bash_installer_preview_propagates_download_failure() {
        use std::os::unix::fs::PermissionsExt;
        let root = env::temp_dir().join(format!("termexo-curl-failure-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let curl = root.join("curl");
        std::fs::write(&curl, "#!/bin/sh\nprintf 'download failed' >&2\nexit 22\n").unwrap();
        std::fs::set_permissions(&curl, std::fs::Permissions::from_mode(0o755)).unwrap();
        let search =
            env::join_paths([root.as_path(), Path::new("/usr/bin"), Path::new("/bin")]).unwrap();
        let mut command = Command::new("/bin/bash");
        command
            .args([
                "-c",
                &script_command_preview("https://example.invalid/install.sh"),
            ])
            .env("PATH", search);
        let result = run_command(command, "Bash", VERSION_TIMEOUT).unwrap();
        std::fs::remove_dir_all(root).unwrap();
        assert!(
            !result.success,
            "an empty bash pipe must not hide curl's failure"
        );
        assert!(result.stderr.contains("download failed"));
    }

    #[test]
    fn native_cli_install_and_rollback_allow_only_the_required_package_script() {
        for agent in ["opencode", "amp"] {
            let package = definition(agent).unwrap().package_name.unwrap();
            let args = npm_install_arguments(package, &format!("{package}@latest"));
            assert!(args.contains(&format!("--allow-scripts={package}")));
            assert!(args.contains(&"--ignore-scripts=false".into()));
        }
        assert_eq!(definition("amp").unwrap().package_name, Some("@ampcode/cli"));
        assert!(
            !npm_install_arguments("@openai/codex", "@openai/codex@latest")
                .iter()
                .any(|arg| arg.starts_with("--allow-scripts"))
        );
    }

    #[test]
    fn accepts_latest_tags_and_exact_versions() {
        assert_eq!(normalize_target_version(None).unwrap(), "latest");
        assert_eq!(
            normalize_target_version(Some("0.145.0")).unwrap(),
            "0.145.0"
        );
        assert_eq!(normalize_target_version(Some("next")).unwrap(), "next");
    }

    #[test]
    fn extracts_the_bare_version_from_cli_output() {
        // The real outputs of both CLIs, which put the version in different positions.
        assert_eq!(extract_version("2.1.224 (Claude Code)"), "2.1.224");
        assert_eq!(extract_version("codex-cli 0.147.0"), "0.147.0");
        assert_eq!(extract_version("0.45.0"), "0.45.0");
        assert_eq!(extract_version("  1.2.3  "), "1.2.3");
        assert_eq!(extract_version("v2.0.1"), "2.0.1");
        assert_eq!(extract_version("1.0.0-beta.1"), "1.0.0-beta.1");
        assert_eq!(extract_version("0.0.1797350443-g96fc4e"), "0.0.1797350443-g96fc4e");
    }

    #[test]
    fn version_extraction_falls_back_to_the_whole_string() {
        // Without a version-looking token the value is kept as-is, so the comparison simply
        // fails to match rather than silently claiming the CLI is current.
        assert_eq!(extract_version("unknown build"), "unknown build");
    }

    #[test]
    fn rejects_target_versions_that_could_become_arguments() {
        for value in ["latest --force", "@scope/package", "1.0.0/../../x", ""] {
            if value.is_empty() {
                assert_eq!(normalize_target_version(Some(value)).unwrap(), "latest");
            } else {
                assert!(normalize_target_version(Some(value)).is_err());
            }
        }
    }

    #[test]
    fn exposes_only_supported_official_packages() {
        assert_eq!(
            definition("claude").unwrap().package_name,
            Some("@anthropic-ai/claude-code")
        );
        assert_eq!(
            definition("codex").unwrap().package_name,
            Some("@openai/codex")
        );
        assert_eq!(
            definition("opencode").unwrap().package_name,
            Some("@opencode/cli")
        );
        assert_eq!(
            definition("grok").unwrap().package_name,
            Some("@xai-official/grok")
        );
        assert_eq!(definition("antigravity").unwrap().package_name, None);
        assert!(definition("shell").is_err());
    }

    /// Every script offered is the vendor's own, and the command shown is the documented
    /// one-liner rather than anything Termexo invented.
    #[cfg(windows)]
    #[test]
    fn every_script_installer_is_the_vendors_own() {
        let expected = [
            ("claude", "https://claude.ai/install.ps1"),
            ("codex", "https://chatgpt.com/codex/install.ps1"),
            ("antigravity", "https://antigravity.google/cli/install.ps1"),
        ];
        for (agent_type, url) in expected {
            let script = definition(agent_type).unwrap().script.unwrap();
            assert_eq!(script.url, url);
            assert!(script_command_preview(url).contains(&format!("irm {url} | iex")));
        }
        // OpenCode publishes none for Windows, and inventing one would install something else.
        assert!(definition("opencode").unwrap().script.is_none());
        assert!(definition("grok").unwrap().script.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn every_unix_script_installer_is_the_vendors_own() {
        let expected = [
            ("claude", "https://claude.ai/install.sh"),
            ("codex", "https://chatgpt.com/codex/install.sh"),
            ("antigravity", "https://antigravity.google/cli/install.sh"),
        ];
        for (agent_type, url) in expected {
            let script = definition(agent_type).unwrap().script.unwrap();
            assert_eq!(script.url, url);
            assert!(script_command_preview(url).starts_with("bash -o pipefail -c "));
            assert!(script_command_preview(url).contains(url));
            assert_eq!(script.directory().unwrap().file_name().unwrap(), "bin");
        }
    }

    #[cfg(unix)]
    #[test]
    fn antigravity_unix_update_invokes_the_installed_binary() {
        let definition = definition("antigravity").unwrap();
        let script = definition.script.unwrap();
        let installation = AgentInstallation {
            agent_type: "antigravity".into(),
            installed: true,
            executable_path: Some("/Users/me/my tools/agy".into()),
            version: Some("1.2.10".into()),
            healthy: true,
            diagnostic: String::new(),
        };
        let plan = build_script_plan_for_installation(&definition, script, installation);
        assert_eq!(plan.action, "upgrade");
        assert_eq!(plan.command_preview, "'/Users/me/my tools/agy' update");
        assert!(plan.ready);
    }

    #[cfg(windows)]
    #[test]
    fn antigravity_uses_its_installed_binary_for_official_updates() {
        let definition = definition("antigravity").unwrap();
        let script = definition.script.unwrap();
        let installation = AgentInstallation {
            agent_type: "antigravity".into(),
            installed: true,
            executable_path: Some("C:\\custom location\\agy.exe".into()),
            version: Some("1.2.10".into()),
            healthy: true,
            diagnostic: String::new(),
        };
        let plan = build_script_plan_for_installation(&definition, script, installation.clone());
        assert_eq!(plan.action, "upgrade");
        assert_eq!(plan.package_spec, "C:\\custom location\\agy.exe");
        assert!(plan
            .command_preview
            .contains("& 'C:\\custom location\\agy.exe' update"));
        assert!(!plan.command_preview.contains("install.ps1"));
        assert!(!plan.supports_version);
        assert_eq!(plan.current_version.as_deref(), Some("1.2.10"));

        let missing_path = build_script_plan_for_installation(
            &definition,
            script,
            AgentInstallation {
                executable_path: None,
                ..installation.clone()
            },
        );
        assert!(!missing_path.ready);

        let first_install = build_script_plan_for_installation(
            &definition,
            script,
            AgentInstallation {
                installed: false,
                executable_path: None,
                version: None,
                healthy: false,
                ..installation
            },
        );
        assert_eq!(first_install.action, "install");
        assert_eq!(first_install.package_spec, script.url);
        assert!(first_install
            .command_preview
            .contains("irm https://antigravity.google/cli/install.ps1 | iex"));
    }

    #[cfg(windows)]
    #[test]
    fn official_update_invokes_the_exact_path_and_preserves_failure_output() {
        let script = definition("antigravity").unwrap().script.unwrap();
        let directory =
            env::temp_dir().join(format!("termexo agy's update {}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let executable = directory.join("agy.cmd");
        fs::write(&executable, "@echo off\r\necho command=%1\r\necho proxy=%HTTPS_PROXY%\r\necho download failed 1>&2\r\nexit /b 7\r\n").unwrap();
        let mut command = Command::new(find_script_shell().unwrap());
        command.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &vendor_expression(script, &executable.to_string_lossy(), "upgrade"),
        ]);
        command.env("HTTPS_PROXY", "http://proxy.example:8080");
        let result = run_command(command, "PowerShell", VERSION_TIMEOUT).unwrap();
        assert!(!result.success);
        assert!(result.stdout.contains("command=update"));
        assert!(result.stdout.contains("proxy=http://proxy.example:8080"));
        assert!(result.stderr.contains("download failed"));
        fs::remove_file(executable).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    /// Asking for an installer the agent does not have is refused, never quietly swapped.
    #[test]
    fn an_installer_the_agent_does_not_have_is_refused() {
        let opencode = definition("opencode").unwrap();
        assert!(choose_installer(&opencode, Some(SCRIPT_INSTALLER)).is_err());

        let antigravity = definition("antigravity").unwrap();
        assert!(choose_installer(&antigravity, Some(NPM_INSTALLER)).is_err());

        // Both available means npm, which is the one that can be pinned and rolled back.
        let claude = definition("claude").unwrap();
        assert!(matches!(
            choose_installer(&claude, None).unwrap(),
            Installer::Npm { .. }
        ));
        assert!(matches!(
            choose_installer(&claude, Some(SCRIPT_INSTALLER)).unwrap(),
            Installer::Script(_)
        ));
    }

    #[test]
    fn automatic_installation_reuses_native_installs_and_avoids_missing_npm() {
        let claude = definition("claude").unwrap();
        let mut installation = AgentInstallation {
            agent_type: "claude".into(),
            installed: false,
            healthy: false,
            executable_path: None,
            version: None,
            diagnostic: String::new(),
        };
        assert!(matches!(
            recommended_installer(&claude, &installation, false).unwrap(),
            Installer::Script(_)
        ));
        assert!(matches!(
            recommended_installer(&claude, &installation, true).unwrap(),
            Installer::Npm { .. }
        ));
        if let Some(directory) = claude.script.unwrap().directory() {
            installation.installed = true;
            installation.executable_path =
                Some(directory.join("claude.exe").to_string_lossy().into_owned());
            assert!(matches!(
                recommended_installer(&claude, &installation, true).unwrap(),
                Installer::Script(_)
            ));
        }
        // An npm-only agent keeps a plan that can explain the missing prerequisite.
        let pi = definition("pi").unwrap();
        assert!(matches!(
            recommended_installer(&pi, &installation, false).unwrap(),
            Installer::Npm { .. }
        ));
        // Explicit advanced settings are respected even when the automatic choice differs.
        assert!(matches!(
            choose_installer(&claude, Some(NPM_INSTALLER)).unwrap(),
            Installer::Npm { .. }
        ));
    }

    /// A CLI found outside the script's own directory stays where it is; the plan has to say so,
    /// because the machine then carries two of them.
    #[cfg(windows)] // asserts Windows paths or PowerShell syntax
    #[test]
    fn a_second_copy_elsewhere_is_reported() {
        let script = definition("claude").unwrap().script.unwrap();
        let directory = script.directory().unwrap();
        let npm_install = AgentInstallation {
            agent_type: "claude".into(),
            installed: true,
            executable_path: Some("C:\\npm\\claude.cmd".into()),
            version: Some("2.1.0".into()),
            healthy: true,
            diagnostic: String::new(),
        };

        assert!(installs_elsewhere(&npm_install, Some(&directory)));

        let same_place = AgentInstallation {
            executable_path: Some(directory.join("claude.exe").to_string_lossy().into_owned()),
            ..npm_install
        };
        assert!(!installs_elsewhere(&same_place, Some(&directory)));
    }

    #[test]
    fn prevents_overlapping_cli_mutations() {
        let manager = CliOperationManager::default();
        assert!(manager.try_begin());
        assert!(!manager.try_begin());
        manager.finish();
        assert!(manager.try_begin());
    }

    #[test]
    fn builds_a_rollback_spec_from_the_detected_cli_version() {
        let plan = CliOperationPlan {
            agent_type: "claude".into(),
            display_name: "Claude Code".into(),
            package_name: "@anthropic-ai/claude-code".into(),
            target_version: "latest".into(),
            installer: "npm".into(),
            supports_version: true,
            package_spec: "@anthropic-ai/claude-code@latest".into(),
            action: "upgrade".into(),
            current_version: Some("2.1.224 (Claude Code)".into()),
            resolved_version: Some("2.2.0".into()),
            up_to_date: false,
            npm_path: Some("npm.cmd".into()),
            npm_version: Some("11.0.0".into()),
            command_preview: String::new(),
            network_profile_id: None,
            network_profile_name: None,
            npm_registry: None,
            ready: true,
            diagnostic: String::new(),
        };

        assert_eq!(
            rollback_package_spec(&plan).as_deref(),
            Some("@anthropic-ai/claude-code@2.1.224")
        );
    }

    #[cfg(windows)]
    #[test]
    fn npm_timeout_stops_the_windows_command_tree() {
        let script_path =
            env::temp_dir().join(format!("termexo-npm-timeout-{}.cmd", std::process::id()));
        fs::write(
            &script_path,
            "@echo off\r\n%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -Command \"Start-Sleep -Seconds 30\"\r\n",
        )
        .unwrap();

        let started = Instant::now();
        let result = run_npm_command(
            &script_path,
            &[],
            &HashMap::new(),
            Duration::from_millis(250),
        )
        .unwrap();
        let elapsed = started.elapsed();
        let _ = fs::remove_file(&script_path);

        assert!(!result.success);
        assert!(result.stderr.contains("npm 操作超时"), "{}", result.stderr);
        assert!(
            elapsed < Duration::from_secs(5),
            "terminating the npm process tree took {elapsed:?}"
        );
    }

    #[test]
    fn manager_tracks_cancellation_state_across_runs() {
        let manager = CliOperationManager::default();
        assert!(!manager.request_cancel());
        assert!(manager.try_begin());
        let flag = manager.cancel_flag();
        assert!(!flag.load(Ordering::Acquire));
        assert!(manager.request_cancel());
        assert!(flag.load(Ordering::Acquire));
        manager.finish();
        assert!(!flag.load(Ordering::Acquire));
        assert!(!manager.request_cancel());
        assert!(manager.try_begin());
        assert!(!manager.cancel_flag().load(Ordering::Acquire));
        manager.finish();
    }

    #[test]
    fn drain_complete_utf8_handles_split_multibyte_characters() {
        let mut buf = Vec::new();
        let bytes = "正在下载 Antigravity".as_bytes();
        // Split right inside a 3-byte Chinese character.
        buf.extend_from_slice(&bytes[..4]);
        let first = drain_complete_utf8(&mut buf);
        assert_eq!(first, "正");
        assert_eq!(buf.len(), 1);
        buf.extend_from_slice(&bytes[4..]);
        let second = drain_complete_utf8(&mut buf);
        assert_eq!(second, "在下载 Antigravity");
        assert!(buf.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn manual_cancel_stops_running_command_and_streams_output() {
        use std::sync::Mutex;

        let script_path =
            env::temp_dir().join(format!("termexo-cancel-stream-{}.cmd", std::process::id()));
        fs::write(
            &script_path,
            "@echo off\r\necho step-1-ready\r\n%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -Command \"Start-Sleep -Seconds 30\"\r\n",
        )
        .unwrap();

        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_trigger = Arc::clone(&cancel);
        let events = Arc::new(Mutex::new(Vec::<CliOperationOutputEvent>::new()));
        let events_sink = Arc::clone(&events);
        let callback: CliOutputCallback = Arc::new(move |event| {
            if event.text.contains("step-1-ready") {
                cancel_trigger.store(true, Ordering::Release);
            }
            events_sink.lock().unwrap().push(event);
        });

        let started = Instant::now();
        let result = run_npm_command_streaming(
            &script_path,
            &[],
            &HashMap::new(),
            None,
            Some(&cancel),
            Some(&callback),
            "antigravity",
        )
        .unwrap();
        let elapsed = started.elapsed();
        let _ = fs::remove_file(&script_path);

        assert!(!result.success);
        assert!(result.cancelled);
        assert!(result.stdout.contains("step-1-ready"), "{}", result.stdout);
        assert!(result.stderr.contains("已手动停止"), "{}", result.stderr);
        assert!(
            elapsed < Duration::from_secs(5),
            "manual cancel took too long: {elapsed:?}"
        );
        let captured = events.lock().unwrap();
        assert!(
            captured
                .iter()
                .any(|event| event.stream == "stdout" && event.text.contains("step-1-ready")),
            "expected live stdout event before exit: {captured:?}"
        );
    }

    #[tokio::test]
    async fn antigravity_direct_download_resumes_from_partial_file_and_verifies_sha512() {
        use axum::{
            http::{header, HeaderMap, StatusCode},
            response::IntoResponse,
            routing::get,
            Router,
        };

        let payload: Vec<u8> = (0..131_072u32).map(|i| (i % 251) as u8).collect();
        let expected_sha512 = {
            let mut hasher = Sha512::new();
            hasher.update(&payload);
            let digest = hasher.finalize();
            let mut hex = String::with_capacity(128);
            for byte in digest {
                use std::fmt::Write as _;
                let _ = write!(&mut hex, "{byte:02x}");
            }
            hex
        };

        let served = Arc::new(payload.clone());
        let seen_range = Arc::new(std::sync::Mutex::new(None::<String>));
        let seen_range_route = Arc::clone(&seen_range);

        let app = Router::new().route(
            "/agy.bin",
            get(move |headers: HeaderMap| {
                let bytes = Arc::clone(&served);
                let seen = Arc::clone(&seen_range_route);
                async move {
                    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok())
                    {
                        *seen.lock().unwrap() = Some(range_val.to_owned());
                        if let Some(start) = range_val
                            .strip_prefix("bytes=")
                            .and_then(|s| s.strip_suffix('-'))
                            .and_then(|s| s.parse::<usize>().ok())
                        {
                            if start < bytes.len() {
                                return (StatusCode::PARTIAL_CONTENT, bytes[start..].to_vec())
                                    .into_response();
                            }
                            return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                        }
                    }
                    (StatusCode::OK, (*bytes).clone()).into_response()
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let dir = tempfile::tempdir().unwrap();
        let part_path = dir.path().join("agy-1.5.20.part");
        let split_at = 40_000usize;
        fs::write(&part_path, &payload[..split_at]).unwrap();

        let client = build_antigravity_http_client(&HashMap::new(), false).unwrap();
        let cancel = AtomicBool::new(false);
        let url = format!("http://{addr}/agy.bin");

        let outcome = download_file_resumable(
            &client,
            &url,
            "1.5.20",
            &expected_sha512,
            &part_path,
            &cancel,
            &None,
        )
        .await;

        match outcome {
            DirectDownloadOutcome::Completed { bytes } => assert_eq!(bytes, payload.len() as u64),
            DirectDownloadOutcome::Cancelled { .. } => panic!("unexpected cancel"),
            DirectDownloadOutcome::Failed(error) => panic!("unexpected failure: {error}"),
        }
        assert_eq!(
            seen_range.lock().unwrap().as_deref(),
            Some("bytes=40000-")
        );
        assert_eq!(fs::read(&part_path).unwrap(), payload);

        // Verify tampered SHA-512 rejects and deletes the corrupted `.part` file.
        let bad_part = dir.path().join("agy-bad.part");
        let bad_outcome = download_file_resumable(
            &client,
            &url,
            "1.5.20",
            &"0".repeat(128),
            &bad_part,
            &cancel,
            &None,
        )
        .await;
        assert!(matches!(bad_outcome, DirectDownloadOutcome::Failed(msg) if msg.contains("SHA-512")));
        assert!(!bad_part.exists());

        server.abort();
    }

    #[tokio::test]
    async fn antigravity_direct_download_cancel_preserves_partial_cache() {
        use axum::{body::Body, routing::get, Router};

        let app = Router::new().route(
            "/slow.bin",
            get(|| async {
                let stream = futures_util::stream::unfold(0u32, |step| async move {
                    if step == 0 {
                        Some((Ok::<Vec<u8>, std::io::Error>(vec![b'a'; 16_384]), 1))
                    } else {
                        tokio::time::sleep(Duration::from_secs(30)).await;
                        None
                    }
                });
                Body::from_stream(stream)
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let dir = tempfile::tempdir().unwrap();
        let part_path = dir.path().join("agy-slow.part");
        let client = build_antigravity_http_client(&HashMap::new(), false).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_trigger = Arc::clone(&cancel);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            cancel_trigger.store(true, Ordering::Release);
        });

        let started = Instant::now();
        let outcome = download_file_resumable(
            &client,
            &format!("http://{addr}/slow.bin"),
            "1.5.20",
            &"f".repeat(128),
            &part_path,
            &cancel,
            &None,
        )
        .await;
        let elapsed = started.elapsed();

        assert!(
            elapsed < Duration::from_secs(5),
            "cancellation took too long: {elapsed:?}"
        );
        match outcome {
            DirectDownloadOutcome::Cancelled { downloaded } => {
                assert_eq!(downloaded, 16_384);
            }
            DirectDownloadOutcome::Completed { .. } => panic!("expected cancellation"),
            DirectDownloadOutcome::Failed(error) => panic!("expected cancellation, got: {error}"),
        }
        assert_eq!(fs::metadata(&part_path).unwrap().len(), 16_384);

        server.abort();
    }
}
