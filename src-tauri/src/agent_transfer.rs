//! Offline native CLI installation for one authenticated, sealed control connection.
//! The sender chooses a supported agent, never a destination path or a command.
use data_encoding::{BASE64URL_NOPAD, HEXLOWER};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
    time::Duration,
};

pub const COMMAND: &str = "transfer_agent_package";
pub const CHUNK_BYTES: usize = 384 * 1024;
pub const MAX_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_UNPACKED: u64 = 1024 * 1024 * 1024;
static INSTALLING: AtomicBool = AtomicBool::new(false);
static DIRECTORY: OnceLock<PathBuf> = OnceLock::new();

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Codex,
    Claude,
}

impl Agent {
    pub fn name(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
        }
    }

    fn executable(self) -> String {
        format!("{}{}", self.name(), env::consts::EXE_SUFFIX)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Target {
    pub os: String,
    pub arch: String,
    pub libc: String,
}

fn runtime_libc() -> &'static str {
    if !cfg!(target_os = "linux") {
        return "native";
    }
    if !cfg!(target_env = "musl") {
        return "gnu";
    }
    // A statically linked musl server can also be deployed on a glibc
    // distribution. Claude's native binary needs the OS's actual loader.
    let arch = env::consts::ARCH;
    if !Path::new(&format!("/lib/ld-musl-{arch}.so.1")).exists() {
        let glibc = match arch {
            "aarch64" => "/lib/ld-linux-aarch64.so.1",
            "x86_64" => "/lib64/ld-linux-x86-64.so.2",
            _ => return "musl",
        };
        if Path::new(glibc).exists() {
            return "gnu";
        }
    }
    "musl"
}

impl Target {
    pub fn local() -> Self {
        Self {
            os: env::consts::OS.into(),
            arch: env::consts::ARCH.into(),
            libc: runtime_libc().into(),
        }
    }

    pub fn package_platform(&self, agent: Agent) -> Result<String, String> {
        let os = match self.os.as_str() {
            "linux" if matches!(self.libc.as_str(), "gnu" | "musl") => "linux",
            "macos" => "darwin",
            "windows" => "win32",
            _ => return Err("当前远程系统不支持离线安装。".into()),
        };
        let arch = match self.arch.as_str() {
            "aarch64" => "arm64",
            "x86_64" => "x64",
            _ => return Err("当前远程 CPU 架构不支持离线安装。".into()),
        };
        let suffix = if os == "linux" && self.libc == "musl" && agent == Agent::Claude {
            "-musl"
        } else {
            ""
        };
        Ok(format!("{os}-{arch}{suffix}"))
    }

    fn exe_suffix(&self) -> &'static str {
        if self.os == "windows" {
            ".exe"
        } else {
            ""
        }
    }

    fn codex_triple(&self) -> String {
        let vendor = match self.os.as_str() {
            "windows" => "pc-windows-msvc",
            "macos" => "apple-darwin",
            _ => "unknown-linux-musl",
        };
        format!("{}-{vendor}", self.arch)
    }
}

pub fn register(root: &Path) {
    let _ = DIRECTORY.set(root.join("agents"));
}

/// Managed versions take precedence over PATH, but keep explicit executable overrides.
pub fn managed_executable(command: &str) -> Option<PathBuf> {
    let agent = [Agent::Codex, Agent::Claude]
        .into_iter()
        .find(|a| a.executable() == command)?;
    Some(
        DIRECTORY
            .get()?
            .join(agent.name())
            .join("bin")
            .join(command),
    )
}

fn bin_directories(agents: &Path) -> [PathBuf; 2] {
    [Agent::Codex, Agent::Claude].map(|agent| agents.join(agent.name()).join("bin"))
}

/// Do not change how a user's shell starts until a managed CLI is installed.
pub fn installed_bins() -> Option<[PathBuf; 2]> {
    let root = DIRECTORY.get()?;
    let bins = bin_directories(root);
    [Agent::Codex, Agent::Claude]
        .iter()
        .zip(&bins)
        .any(|(agent, dir)| dir.join(agent.executable()).is_file())
        .then_some(bins)
}

pub fn path_with_bins(bins: &[PathBuf]) -> Result<std::ffi::OsString, String> {
    let current = env::var_os("PATH").unwrap_or_default();
    let rest = env::split_paths(&current).filter(|path| !bins.contains(path));
    env::join_paths(bins.iter().cloned().chain(rest)).map_err(|e| e.to_string())
}

#[cfg(not(feature = "desktop"))]
pub fn prepare_path(root: &Path) -> Result<(), String> {
    let joined = path_with_bins(&bin_directories(&root.join("agents")))?;
    // Called before the standalone host starts any workers.
    env::set_var("PATH", joined);
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Describe,
    Begin {
        agent: Agent,
        size: u64,
        sha256: String,
    },
    Chunk {
        offset: u64,
        data: String,
    },
    Finish,
    Abort,
}

struct Exclusive;

impl Drop for Exclusive {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::Release);
    }
}

struct Upload {
    file: fs::File,
    staging: tempfile::TempDir,
    agent: Agent,
    size: u64,
    received: u64,
    sha256: String,
    digest: Sha256,
    _exclusive: Exclusive,
}

#[derive(Default)]
pub struct Transfer(Option<Upload>);

impl Transfer {
    /// A disconnect drops the session, pending file and exclusive guard together.
    pub fn handle(
        &mut self,
        root: &Path,
        sealed: bool,
        read_only: bool,
        args: Value,
    ) -> Result<Value, String> {
        if read_only || !sealed {
            return Err("离线安装需要加密连接及控制令牌。".into());
        }
        let target = Target::local();
        let request: Request =
            serde_json::from_value(args).map_err(|_| "无效的安装包传输请求。")?;
        match request {
            Request::Describe => {
                let installed: Vec<_> = [Agent::Codex, Agent::Claude]
                    .into_iter()
                    .filter(|a| {
                        root.join(a.name())
                            .join("bin")
                            .join(a.executable())
                            .is_file()
                    })
                    .collect();
                let volume = if root.exists() {
                    root
                } else {
                    root.parent().unwrap_or(root)
                };
                Ok(json!({
                    "target": target,
                    "installed": installed,
                    "availableBytes": fs2::available_space(volume).ok()
                }))
            }
            Request::Begin {
                agent,
                size,
                sha256,
            } => {
                target.package_platform(agent)?;
                if !(1..=MAX_BYTES).contains(&size)
                    || sha256.len() != 64
                    || !sha256.bytes().all(|c| c.is_ascii_hexdigit())
                {
                    return Err("请提供有效的 SHA-256 和不超过 512 MiB 的安装包。".into());
                }
                INSTALLING
                    .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                    .map_err(|_| "已有一个安装包正在传输或安装，请稍后重试。")?;
                let exclusive = Exclusive;
                fs::create_dir_all(root).map_err(io_error)?;
                let staging = tempfile::Builder::new()
                    .prefix(".upload-")
                    .tempdir_in(root)
                    .map_err(io_error)?;
                let file = fs::File::options()
                    .write(true)
                    .read(true)
                    .create_new(true)
                    .open(staging.path().join("package"))
                    .map_err(io_error)?;
                self.0 = Some(Upload {
                    file,
                    staging,
                    agent,
                    size,
                    received: 0,
                    sha256: sha256.to_ascii_lowercase(),
                    digest: Sha256::new(),
                    _exclusive: exclusive,
                });
                Ok(json!(0))
            }
            Request::Chunk { offset, data } => {
                let mut upload = self.0.take().ok_or("没有待接收的安装包。")?;
                if offset != upload.received || data.is_empty() || data.len() > CHUNK_BYTES * 4 / 3
                {
                    return Err("安装包分片大小或顺序无效。".into());
                }
                let bytes = BASE64URL_NOPAD
                    .decode(data.as_bytes())
                    .map_err(|_| "分片编码无效。")?;
                upload.received += bytes.len() as u64;
                if upload.received > upload.size {
                    return Err("接收数据超出声明长度。".into());
                }
                upload.file.write_all(&bytes).map_err(io_error)?;
                upload.digest.update(&bytes);
                let offset = upload.received;
                self.0 = Some(upload);
                Ok(json!(offset))
            }
            Request::Finish => self
                .0
                .take()
                .ok_or("没有待安装的文件。")?
                .finish(root, &target),
            Request::Abort => {
                self.0 = None;
                Ok(Value::Null)
            }
        }
    }
}

fn io_error(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::StorageFull {
        return "远端安装目录的可用空间不足，请清理空间后再试。".into();
    }
    format!("无法处理安装包，请检查可用空间、目录权限和文件格式：{error}")
}

impl Upload {
    fn finish(mut self, root: &Path, target: &Target) -> Result<Value, String> {
        if self.received != self.size || self.sha256 != HEXLOWER.encode(&self.digest.finalize()) {
            return Err("安装包长度或 SHA-256 校验失败，请重新传输。".into());
        }
        self.file.rewind().map_err(io_error)?;
        let release = self.staging.path().join("new");
        let binary = release.join("bin").join(self.agent.executable());
        extract(&mut self.file, &release, self.agent, target)?;
        drop(self.file);
        let version = check_version(&binary, self.agent)?;
        let dest = root.join(self.agent.name());
        let previous = self.staging.path().join("previous");
        let replacing = dest.try_exists().map_err(io_error)?;
        if replacing {
            fs::rename(&dest, &previous).map_err(io_error)?;
        }
        if let Err(error) = fs::rename(&release, &dest) {
            if replacing && fs::rename(&previous, &dest).is_err() {
                let path = self.staging.keep().join("previous");
                return Err(format!(
                    "切换版本失败，原版本已保留在 {}：{error}",
                    path.display()
                ));
            }
            return Err(io_error(error));
        }
        Ok(
            json!({"agent":self.agent,"version":version,"path":dest.join("bin").join(self.agent.executable()),"sha256":self.sha256}),
        )
    }
}

// Only single, portable library or license filenames in known resource folders.
// Reject separators, drive letters, alternate data streams and device names.
fn voice_file(item: &str, target: &Target) -> Option<PathBuf> {
    let item = item.strip_prefix("codex-resources/voice/")?;
    let (dir, name) = item.rsplit_once('/').unwrap_or(("", item));
    if name.is_empty()
        || name.len() > 120
        || name.starts_with('.')
        || name.ends_with('.')
        || name.contains("..")
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return None;
    }
    let allowed = match dir {
        "" => matches!(
            name,
            "manifest.json" | "runtime.json" | "sources.json" | "NOTICE.md" | "windows-crt.json"
        ),
        "licenses" => matches!(
            name,
            "PCRE2.md"
                | "LGPL-2.1.txt"
                | "libffi.txt"
                | "Opus.txt"
                | "proxy-libintl.txt"
                | "sljit.txt"
                | "zlib.txt"
        ),
        "bin" if target.os == "windows" => {
            name.ends_with(".dll")
                && [
                    "gio-",
                    "glib-",
                    "gmodule-",
                    "gobject-",
                    "gst",
                    "intl-",
                    "libffi-",
                    "opus.",
                    "pcre2-",
                    "vcruntime",
                    "z.",
                ]
                .iter()
                .any(|prefix| name.starts_with(prefix))
        }
        "lib" | "lib/gstreamer-1.0" => {
            name.starts_with("lib")
                && match target.os.as_str() {
                    "linux" => {
                        name.ends_with(".so")
                            || name.split_once(".so.").is_some_and(|(_, v)| {
                                v.bytes().all(|c| c == b'.' || c.is_ascii_digit())
                            })
                    }
                    "macos" => name.ends_with(".dylib"),
                    _ => false,
                }
        }
        _ => false,
    };
    allowed.then(|| PathBuf::from("codex-resources/voice").join(dir).join(name))
}

// The archive cannot choose an installation directory. Ignore scripts, other
// architectures, links and device nodes. Keep the native release layout intact.
fn destination(path: &str, agent: Agent, target: &Target) -> Option<PathBuf> {
    let suffix = target.exe_suffix();
    let exe = format!("{}{suffix}", agent.name());
    let binary = PathBuf::from("bin").join(&exe);
    if path == exe || path == format!("package/{exe}") {
        return Some(binary);
    }
    if agent == Agent::Claude {
        return (path == "package/LICENSE.md").then(|| PathBuf::from("LICENSE.md"));
    }
    let triple = target.codex_triple();
    if path == format!("codex-{triple}{suffix}") {
        return Some(binary);
    }
    let item = path.strip_prefix(&format!("package/vendor/{triple}/"))?;
    if item == format!("bin/{exe}") || item == format!("codex/{exe}") {
        return Some(binary);
    }
    if item == "codex-package.json" {
        return Some(PathBuf::from("codex-package.json"));
    }
    for (src, dst) in [
        ("bin/codex-code-mode-host", "bin/codex-code-mode-host"),
        (
            "codex-resources/voice/bin/codex-voice-host",
            "codex-resources/voice/bin/codex-voice-host",
        ),
        (
            "codex-resources/codex-command-runner",
            "codex-resources/codex-command-runner",
        ),
        (
            "codex-resources/codex-windows-sandbox-setup",
            "codex-resources/codex-windows-sandbox-setup",
        ),
        ("codex-path/rg", "codex-path/rg"),
        ("path/rg", "codex-path/rg"),
        ("codex-resources/bwrap", "codex-resources/bwrap"),
        ("bin/codex-windows-sandbox", "bin/codex-windows-sandbox"),
        ("bin/codex-command-runner", "bin/codex-command-runner"),
    ] {
        if item == format!("{src}{suffix}") {
            return Some(PathBuf::from(format!("{dst}{suffix}")));
        }
    }
    voice_file(item, target)
}

fn copy_asset(mut input: impl Read, destination: &Path, size: u64) -> Result<(), String> {
    if size == 0 || size > MAX_BYTES {
        return Err("安装包内的程序大小无效。".into());
    }
    fs::create_dir_all(destination.parent().unwrap()).map_err(io_error)?;
    let mut out = fs::File::options()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(io_error)?;
    if std::io::copy(&mut input.by_ref().take(size), &mut out).map_err(io_error)? != size {
        return Err("安装包内容不完整。".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let executable = destination.extension().is_none();
        out.set_permissions(fs::Permissions::from_mode(if executable {
            0o700
        } else {
            0o600
        }))
        .map_err(io_error)?;
    }
    out.sync_all().map_err(io_error)
}

/// Inspect the receiver's binary before uploading a user-selected archive.
/// This never executes or extracts programs on the sending computer. The
/// receiving host always repeats its own validation after the transfer.
#[cfg(feature = "desktop")]
pub(crate) fn check_local_file(
    file: &mut fs::File,
    agent: Agent,
    target: &Target,
) -> Result<(), String> {
    let mut magic = [0; 2];
    file.read_exact(&mut magic).map_err(|_| "安装包不完整。")?;
    file.rewind().map_err(|e| e.to_string())?;
    if magic != [0x1f, 0x8b] {
        return verify_image(file, target);
    }
    let binary = PathBuf::from("bin").join(format!("{}{}", agent.name(), target.exe_suffix()));
    let mut archive = tar::Archive::new(GzDecoder::new(file).take(MAX_UNPACKED));
    for item in archive
        .entries()
        .map_err(|_| "无法读取本机压缩包。")?
        .take(4096)
    {
        let entry = item.map_err(|_| "本机压缩包无效或不完整。")?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let expected = std::str::from_utf8(&entry.path_bytes())
            .ok()
            .and_then(|name| destination(name, agent, target))
            .is_some_and(|path| path == binary);
        if expected {
            return verify_image(entry, target);
        }
    }
    Err(format!(
        "离线包中没有适用于 {} / {} 的 {} 程序，请选择对应平台的原生包。",
        target.os,
        target.arch,
        agent.name()
    ))
}

fn extract(
    file: &mut fs::File,
    release: &Path,
    agent: Agent,
    target: &Target,
) -> Result<(), String> {
    let mut magic = [0; 2];
    file.read_exact(&mut magic).map_err(io_error)?;
    file.rewind().map_err(io_error)?;
    let binary = release
        .join("bin")
        .join(format!("{}{}", agent.name(), target.exe_suffix()));
    if magic == [0x1f, 0x8b] {
        let mut archive = tar::Archive::new(GzDecoder::new(file).take(MAX_UNPACKED + 1));
        for (index, item) in archive.entries().map_err(io_error)?.enumerate() {
            if index >= 4096 {
                return Err("安装包中的文件过多。".into());
            }
            let mut entry = item.map_err(io_error)?;
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let name = entry.path_bytes();
            let Ok(name) = std::str::from_utf8(&name) else {
                continue;
            };
            let Some(relative) = destination(name, agent, target) else {
                continue;
            };
            let size = entry.size();
            copy_asset(&mut entry, &release.join(relative), size)?;
        }
        // Read through the gzip trailer even when tar reaches its end marker
        // early, so a truncated or corrupt local archive cannot be activated.
        let mut decoded = archive.into_inner();
        std::io::copy(&mut decoded, &mut std::io::sink()).map_err(io_error)?;
        if decoded.limit() == 0 {
            return Err("安装包展开后超过 1 GiB。".into());
        }
        if !binary.is_file() {
            return Err("安装包中未找到对应平台的 Agent 程序，请选择平台原生包。".into());
        }
    } else {
        let size = file.metadata().map_err(io_error)?.len();
        copy_asset(file, &binary, size)?;
    }
    verify_native(&binary, target)
}

fn verify_native(path: &Path, target: &Target) -> Result<(), String> {
    verify_image(fs::File::open(path).map_err(io_error)?, target)
}

fn verify_image(mut file: impl Read, target: &Target) -> Result<(), String> {
    let mut bytes = [0u8; 64];
    file.read_exact(&mut bytes)
        .map_err(|_| "程序文件不完整。")?;
    let arm = target.arch == "aarch64";
    let matches = match target.os.as_str() {
        "linux" => {
            bytes.starts_with(b"\x7fELF\x02\x01")
                && u16::from_le_bytes([bytes[18], bytes[19]]) == if arm { 183 } else { 62 }
        }
        "windows" if bytes.starts_with(b"MZ") => {
            let offset = u32::from_le_bytes(bytes[60..64].try_into().unwrap()) as u64;
            if !(64..=1024 * 1024).contains(&offset) {
                return Err("Windows 可执行程序头无效。".into());
            }
            std::io::copy(&mut file.by_ref().take(offset - 64), &mut std::io::sink())
                .map_err(|_| "无法读取 Windows 可执行程序。")?;
            let mut pe = [0; 6];
            file.read_exact(&mut pe)
                .map_err(|_| "Windows 可执行程序不完整。")?;
            pe.starts_with(b"PE\0\0")
                && u16::from_le_bytes([pe[4], pe[5]]) == if arm { 0xaa64 } else { 0x8664 }
        }
        "macos" => {
            let cpu = if arm {
                0x0100_000c_u32
            } else {
                0x0100_0007_u32
            };
            match &bytes[..4] {
                [0xcf, 0xfa, 0xed, 0xfe] => bytes[4..8] == cpu.to_le_bytes(),
                [0xca, 0xfe, 0xba, magic @ (0xbe | 0xbf)] => {
                    let count = u32::from_be_bytes(bytes[4..8].try_into().unwrap()) as usize;
                    let stride = if *magic == 0xbe { 20 } else { 32 };
                    if !(1..=32).contains(&count) {
                        return Err("macOS 通用程序头无效。".into());
                    }
                    let mut records = vec![0; count * stride];
                    (&bytes[8..])
                        .chain(file)
                        .read_exact(&mut records)
                        .map_err(|_| "macOS 通用程序头不完整。")?;
                    records
                        .chunks_exact(stride)
                        .any(|entry| entry[..4] == cpu.to_be_bytes())
                }
                _ => false,
            }
        }
        _ => false,
    };
    if !matches {
        return Err(format!(
            "程序与远端 {} / {} 架构不匹配。",
            target.os, target.arch
        ));
    }
    Ok(())
}

fn check_version(path: &Path, agent: Agent) -> Result<String, String> {
    let output = crate::process::run_with_timeout(
        crate::process::hidden_command(path).arg("--version"),
        Duration::from_secs(25),
    )
    .map_err(|e| format!("无法启动 {}，请检查系统依赖：{e}", agent.name()))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let version = stdout.lines().next().unwrap_or_default().trim();
    if !output.status.success()
        || version.len() > 200
        || !version.to_ascii_lowercase().contains(agent.name())
        || !version.bytes().any(|c| c.is_ascii_digit())
    {
        let diagnostic = String::from_utf8_lossy(&output.stderr)
            .chars()
            .take(300)
            .collect::<String>();
        return Err(format!(
            "{} 版本检查失败，原安装未变更。{diagnostic}",
            agent.name()
        ));
    }
    Ok(version.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(os: &str, arch: &str, libc: &str) -> Target {
        Target {
            os: os.into(),
            arch: arch.into(),
            libc: libc.into(),
        }
    }

    #[test]
    fn packages_follow_the_receiver_os_cpu_and_libc() {
        for (os, arch, libc, codex, claude) in [
            (
                "linux",
                "aarch64",
                "musl",
                "linux-arm64",
                "linux-arm64-musl",
            ),
            ("linux", "x86_64", "musl", "linux-x64", "linux-x64-musl"),
            ("linux", "x86_64", "gnu", "linux-x64", "linux-x64"),
            ("linux", "aarch64", "gnu", "linux-arm64", "linux-arm64"),
            ("macos", "aarch64", "native", "darwin-arm64", "darwin-arm64"),
            ("windows", "x86_64", "native", "win32-x64", "win32-x64"),
        ] {
            let platform = target(os, arch, libc);
            assert_eq!(platform.package_platform(Agent::Codex).unwrap(), codex);
            assert_eq!(platform.package_platform(Agent::Claude).unwrap(), claude);
        }
        assert!(target("linux", "armv7", "musl")
            .package_platform(Agent::Codex)
            .is_err());
        assert!(target("freebsd", "x86_64", "native")
            .package_platform(Agent::Claude)
            .is_err());
        assert!(target("linux", "x86_64", "other")
            .package_platform(Agent::Claude)
            .is_err());
    }

    #[test]
    fn native_check_distinguishes_arm64_from_x64_and_foreign_formats() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("fixture");
        let arm = target("linux", "aarch64", "musl");
        let pc = target("windows", "x86_64", "native");
        let mut image = [0u8; 128];
        image[..6].copy_from_slice(b"\x7fELF\x02\x01");
        image[18] = 183;
        fs::write(&file, image).unwrap();
        assert!(verify_native(&file, &arm).is_ok());
        assert!(verify_native(&file, &target("linux", "x86_64", "gnu")).is_err());
        assert!(verify_native(&file, &pc).is_err());
        image[0..2].copy_from_slice(b"MZ");
        image[60] = 64;
        image[64..70].copy_from_slice(b"PE\0\0\x64\x86");
        fs::write(&file, image).unwrap();
        assert!(verify_native(&file, &pc).is_ok());
        assert!(verify_native(&file, &arm).is_err());
        assert!(verify_native(&file, &target("windows", "aarch64", "native")).is_err());
    }

    #[test]
    fn universal_macos_binaries_must_contain_the_requested_cpu() {
        let mut bytes = [0u8; 80];
        bytes[..8].copy_from_slice(b"\xca\xfe\xba\xbe\0\0\0\x02");
        bytes[8..12].copy_from_slice(&0x0100_0007_u32.to_be_bytes());
        let mac = target("macos", "aarch64", "native");
        assert!(verify_image(&bytes[..], &mac).is_err());
        bytes[28..32].copy_from_slice(&0x0100_000c_u32.to_be_bytes());
        assert!(verify_image(&bytes[..], &mac).is_ok());
        bytes[7] = 255;
        assert!(verify_image(&bytes[..], &mac).is_err());
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn sender_checks_the_remote_platform_and_agent_before_transferring() {
        let mut file = tempfile::tempfile().unwrap();
        let mut archive = tar::Builder::new(flate2::write::GzEncoder::new(
            &mut file,
            flate2::Compression::fast(),
        ));
        let mut header = tar::Header::new_gnu();
        header.set_size(64);
        header.set_mode(0o755);
        let mut image = [0u8; 64];
        image[..6].copy_from_slice(b"\x7fELF\x02\x01");
        image[18] = 183;
        archive
            .append_data(
                &mut header,
                "package/vendor/aarch64-unknown-linux-musl/bin/codex",
                &image[..],
            )
            .unwrap();
        archive.into_inner().unwrap().finish().unwrap();
        let arm = target("linux", "aarch64", "musl");
        for (agent, target, ok) in [
            (Agent::Codex, arm.clone(), true),
            (Agent::Claude, arm, false),
            (Agent::Codex, target("linux", "x86_64", "gnu"), false),
            (Agent::Codex, target("windows", "aarch64", "native"), false),
        ] {
            file.rewind().unwrap();
            assert_eq!(check_local_file(&mut file, agent, &target).is_ok(), ok);
        }
    }

    #[test]
    fn native_resources_stay_in_their_platform_directories() {
        let linux = target("linux", "aarch64", "musl");
        let windows = target("windows", "x86_64", "native");
        let resource = |item: &str, target: &Target| {
            destination(
                &format!(
                    "package/vendor/{}/codex-resources/voice/{item}",
                    target.codex_triple()
                ),
                Agent::Codex,
                target,
            )
        };
        for item in [
            "manifest.json",
            "licenses/Opus.txt",
            "lib/libgio-2.0.so.0",
            "lib/gstreamer-1.0/libgstapp.so",
        ] {
            assert_eq!(
                resource(item, &linux),
                Some(PathBuf::from("codex-resources/voice").join(item))
            );
        }
        assert!(resource("bin/gstapp.dll", &windows).is_some());
        assert!(resource("bin/gstapp.dll", &linux).is_none());
        assert!(resource("lib/libglib.so.1", &windows).is_none());
        for item in [
            "lib/../../bin/codex",
            r"bin/gst\..\evil.dll",
            "lib/lib:secret.so",
            "bin/NUL.dll",
            "lib/libhost.so.exe",
            "lib/lib.so.2/../../etc",
            "licenses/postinstall",
            "lib/lib.so.1.",
            "manifest.json/../.ssh",
        ] {
            assert!(resource(item, &linux).is_none());
            assert!(resource(item, &windows).is_none());
        }
        assert_eq!(
            destination("package/LICENSE.md", Agent::Claude, &linux),
            Some("LICENSE.md".into())
        );
    }

    #[test]
    fn corrupt_gzip_trailer_is_not_ignored_after_the_last_tar_entry() {
        let dir = tempfile::tempdir().unwrap();
        let mut file = tempfile::tempfile().unwrap();
        let mut archive = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::fast(),
        ));
        let mut header = tar::Header::new_gnu();
        header.set_size(64);
        header.set_mode(0o755);
        let mut image = [0u8; 64];
        image[..6].copy_from_slice(b"\x7fELF\x02\x01");
        image[18] = 183;
        archive
            .append_data(&mut header, "codex", &image[..])
            .unwrap();
        let mut bytes = archive.into_inner().unwrap().finish().unwrap();
        let arm = target("linux", "aarch64", "musl");
        file.write_all(&bytes).unwrap();
        file.rewind().unwrap();
        extract(&mut file, &dir.path().join("valid"), Agent::Codex, &arm).unwrap();
        let crc = bytes.len() - 8;
        bytes[crc] ^= 1;
        file.rewind().unwrap();
        file.write_all(&bytes).unwrap();
        file.rewind().unwrap();
        assert!(extract(&mut file, &dir.path().join("corrupt"), Agent::Codex, &arm).is_err());
    }

    #[test]
    fn extraction_never_uses_a_path_from_the_package_as_a_destination() {
        let platform = Target::local();
        let name = Agent::Codex.executable();
        let prefix = format!("package/vendor/{}", platform.codex_triple());
        assert_eq!(
            destination(&format!("{prefix}/bin/{name}"), Agent::Codex, &platform),
            Some(PathBuf::from("bin").join(&name))
        );
        for item in [
            "../codex",
            "/bin/codex",
            "package/vendor/other/bin/codex",
            "package/../../codex",
            "package/bin/postinstall",
            "package/.ssh/authorized_keys",
            "package/claude",
        ] {
            assert!(destination(item, Agent::Codex, &platform).is_none());
        }
        let dir = tempfile::tempdir().unwrap();
        let release = dir.path().join("release");
        let mut file = tempfile::tempfile().unwrap();
        let mut archive = tar::Builder::new(flate2::write::GzEncoder::new(
            &mut file,
            flate2::Compression::fast(),
        ));
        let mut link = tar::Header::new_gnu();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_mode(0o755);
        link.set_size(0);
        archive
            .append_link(&mut link, format!("package/{name}"), "../target")
            .unwrap();
        archive.into_inner().unwrap().finish().unwrap();
        file.rewind().unwrap();
        assert!(extract(&mut file, &release, Agent::Codex, &platform).is_err());
        assert!(!release.exists());
    }

    #[test]
    fn transfer_requires_sealed_control_and_discards_invalid_or_interrupted_uploads() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("agents");
        let mut owner = Transfer::default();
        let mut other = Transfer::default();
        let describe = json!({"action":"describe"});
        assert!(owner.handle(&root, false, false, describe.clone()).is_err());
        assert!(owner.handle(&root, true, true, describe.clone()).is_err());
        assert_eq!(
            owner.handle(&root, true, false, describe).unwrap()["installed"],
            json!([])
        );
        let begin = json!({"action":"begin","agent":"codex","size":1,"sha256":"0".repeat(64)});
        let chunk = json!({"action":"chunk","data":"AA","offset":0});
        let finish = json!({"action":"finish"});
        for (key, value) in [
            ("size", json!(0)),
            ("size", json!(MAX_BYTES + 1)),
            ("sha256", json!("bad")),
            ("path", json!("../test")),
            ("agent", json!("unknown")),
        ] {
            let mut modified = begin.clone();
            modified[key] = value;
            assert!(owner.handle(&root, true, false, modified).is_err());
        }
        assert!(!root.exists());
        owner.handle(&root, true, false, begin.clone()).unwrap();
        assert!(other.handle(&root, true, false, begin.clone()).is_err());
        assert!(other.handle(&root, true, false, chunk.clone()).is_err());
        drop(owner);
        assert_eq!(root.read_dir().unwrap().count(), 0);
        for invalid in [
            json!({"action":"chunk","data":"AA","offset":1}),
            json!({"action":"chunk","data":"AAE","offset":0}),
            json!({"action":"chunk","data":"!","offset":0}),
            json!({"action":"chunk","data":"A".repeat(CHUNK_BYTES*4/3+1),"offset":0}),
            finish.clone(),
        ] {
            other.handle(&root, true, false, begin.clone()).unwrap();
            assert!(other.handle(&root, true, false, invalid).is_err());
            assert_eq!(root.read_dir().unwrap().count(), 0);
        }
        other.handle(&root, true, false, begin.clone()).unwrap();
        assert_eq!(other.handle(&root, true, false, chunk).unwrap(), 1);
        assert!(other
            .handle(&root, true, false, finish.clone())
            .unwrap_err()
            .contains("SHA-256"));
        other.handle(&root, true, false, begin.clone()).unwrap();
        other
            .handle(&root, true, false, json!({"action":"abort"}))
            .unwrap();
        assert_eq!(root.read_dir().unwrap().count(), 0);
        let old = root.join("codex/bin").join(Agent::Codex.executable());
        fs::create_dir_all(old.parent().unwrap()).unwrap();
        fs::write(&old, "working").unwrap();
        let bad = b"invalid binary";
        let mut request = begin;
        request["size"] = json!(bad.len());
        request["sha256"] = json!(HEXLOWER.encode(&Sha256::digest(bad)));
        other.handle(&root, true, false, request).unwrap();
        other
            .handle(
                &root,
                true,
                false,
                json!({"action":"chunk","offset":0,"data":BASE64URL_NOPAD.encode(bad)}),
            )
            .unwrap();
        assert!(other.handle(&root, true, false, finish).is_err());
        assert_eq!(fs::read_to_string(old).unwrap(), "working");
        assert_eq!(root.read_dir().unwrap().count(), 1);
    }
}
