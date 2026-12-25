//! Discovers updates through official release metadata and verifies downloaded packages
//! before handing them to the platform installer. Configured npm registries supply both
//! release metadata and package bytes, just as they do for npm installations.

mod network;
pub(crate) use network::UpdateNetwork;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, ClientBuilder, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256, Sha512};
use tokio::io::AsyncWriteExt;

const GITHUB_API: &str = "https://api.github.com/repos/gemron/Termexo/releases";
const GITHUB_DOWNLOAD: &str = "https://github.com/gemron/Termexo/releases/download";
pub const RELEASES_PAGE: &str = "https://github.com/gemron/Termexo/releases/latest";
pub const RELEASES_TAG: &str = "https://github.com/gemron/Termexo/releases/tag/";
const NPM_API: &str = "https://registry.npmjs.org/termexo";
const NPM_MIRROR: &str = "https://registry.npmmirror.com/termexo";
const MAX_DOWNLOAD_BYTES: u64 = 180_000_000;
const UPDATER_USER_AGENT: &str = "Termexo-Updater";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_notes: Option<String>,
    pub release_url: String,
    pub published_at: Option<String>,
    pub installed_via_npm: bool,
    pub install_method: InstallMethod,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallMethod {
    Restart,
    OpenInstaller,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PackageKind {
    Npm,
    WindowsExe,
    WindowsMsi,
    MacArm,
    MacIntel,
    LinuxAmd64,
    LinuxArm64,
    Manual,
}

impl PackageKind {
    fn filename(self, version: &str) -> Option<String> {
        Some(match self {
            Self::Npm => format!("termexo-{version}.tgz"),
            Self::WindowsExe => format!("Termexo_{version}_x64-setup.exe"),
            Self::WindowsMsi => format!("Termexo_{version}_x64_en-US.msi"),
            Self::MacArm => format!("Termexo_{version}_aarch64.dmg"),
            Self::MacIntel => format!("Termexo_{version}_x64.dmg"),
            Self::LinuxAmd64 => format!("Termexo_{version}_amd64.deb"),
            Self::LinuxArm64 => format!("Termexo_{version}_arm64.deb"),
            Self::Manual => return None,
        })
    }

    fn install_method(self) -> InstallMethod {
        match self {
            Self::Npm | Self::WindowsExe | Self::WindowsMsi => InstallMethod::Restart,
            Self::MacArm | Self::MacIntel | Self::LinuxAmd64 | Self::LinuxArm64 => {
                InstallMethod::OpenInstaller
            }
            Self::Manual => InstallMethod::Manual,
        }
    }
}

#[derive(Clone, Copy)]
struct Installation {
    package: PackageKind,
    via_npm: bool,
}

fn installation() -> Installation {
    let executable = std::env::current_exe().unwrap_or_default();
    let path = executable.to_string_lossy().replace('\\', "/");
    let via_npm = windows_npm_prefix(&executable).is_some() || path.contains("/Termexo/npm/");
    let package = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") if windows_npm_install_prefix(&executable).is_some() => {
            PackageKind::Npm
        }
        _ if via_npm => PackageKind::Manual,
        ("windows", "x86_64") => {
            if executable.with_file_name("Uninstall.exe").is_file() {
                PackageKind::WindowsExe
            } else {
                PackageKind::WindowsMsi
            }
        }
        ("macos", "aarch64") => PackageKind::MacArm,
        ("macos", "x86_64") => PackageKind::MacIntel,
        ("linux", "x86_64") if Path::new("/usr/bin/dpkg").is_file() => PackageKind::LinuxAmd64,
        ("linux", "aarch64") if Path::new("/usr/bin/dpkg").is_file() => PackageKind::LinuxArm64,
        _ => PackageKind::Manual,
    };
    Installation { package, via_npm }
}

pub(crate) fn windows_npm_install_prefix(executable: &Path) -> Option<PathBuf> {
    let source = std::env::var_os("TERMEXO_NPM_SOURCE").map(PathBuf::from);
    windows_npm_install_prefix_from(executable, source.as_deref()).map(Path::to_path_buf)
}

fn windows_npm_install_prefix_from<'a>(
    executable: &'a Path,
    source: Option<&'a Path>,
) -> Option<&'a Path> {
    let cached = executable
        .parent()
        .and_then(Path::parent)
        .is_some_and(|root| root.ends_with("Termexo/npm"));
    let package_executable = if cached { source? } else { executable };
    let prefix = windows_npm_prefix(package_executable)?;
    // An npx run has a package beneath the npm cache instead of a global installation.
    (!prefix.components().any(|part| part.as_os_str() == "_npx")).then_some(prefix)
}

fn windows_npm_prefix(executable: &Path) -> Option<&Path> {
    let platform = executable.parent()?;
    let vendor = platform.parent()?;
    let package = vendor.parent()?;
    let modules = package.parent()?;
    (executable.is_absolute()
        && executable.file_name()? == "termexo.exe"
        && platform.file_name()? == "win32-x64"
        && vendor.file_name()? == "vendor"
        && package.file_name()? == "termexo"
        && modules.file_name()? == "node_modules")
        .then(|| modules.parent())
        .flatten()
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    body: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    size: u64,
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NpmRelease {
    version: String,
    dist: NpmDistribution,
    #[serde(default)]
    termexo_installers: HashMap<String, String>,
    termexo_release_notes: Option<String>,
}

#[derive(Debug, Deserialize)]
struct NpmDistribution {
    integrity: String,
    tarball: Option<String>,
}

#[derive(Deserialize)]
struct NpmPackument {
    #[serde(default, rename = "dist-tags")]
    tags: HashMap<String, String>,
    versions: HashMap<String, serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ConfiguredNpmMetadata {
    Version(NpmRelease),
    Package(NpmPackument),
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Beta,
}

impl UpdateChannel {
    pub(crate) fn allows(self, version: &str) -> bool {
        version_tag(version) == Some(version) && (self == Self::Beta || !version.contains('-'))
    }
}

// Only canonical release versions may become paths, tags or package names.
pub(crate) fn version_tag(value: &str) -> Option<&str> {
    let version = value.strip_prefix('v').unwrap_or(value);
    let core = version.split('-').next()?;
    (core.split('.').count() == 3
        && Version::parse(version).is_some()
        && version.as_bytes().first()?.is_ascii_digit())
    .then_some(version)
}

#[derive(Debug, PartialEq, Eq)]
struct Version {
    core: [u32; 3],
    beta: Option<u32>,
}

impl Version {
    fn parse(value: &str) -> Option<Self> {
        let version = value.strip_prefix(['v', 'V']).unwrap_or(value);
        let number = |part: &str| {
            if part.is_empty()
                || (part.len() > 1 && part.starts_with('0'))
                || !part.bytes().all(|c| c.is_ascii_digit())
            {
                return None;
            }
            part.parse::<u32>().ok()
        };
        let (base, beta) = match version.split_once("-beta.") {
            Some((base, n)) => (base, Some(number(n).filter(|n| *n > 0)?)),
            None => (version, None),
        };
        // Retain support for old installed versions such as 0.4.
        let mut core = [0; 3];
        for (index, part) in base.split('.').enumerate() {
            *core.get_mut(index)? = number(part)?;
        }
        Some(Self { core, beta })
    }

    fn key(&self) -> ([u32; 3], bool, Option<u32>) {
        // For one core version, beta.2 < beta.10 < the final release.
        (self.core, self.beta.is_none(), self.beta)
    }
}

fn is_update_available(current: &str, latest: &str) -> bool {
    match (Version::parse(current), Version::parse(latest)) {
        (Some(current), Some(latest)) => latest.key() > current.key(),
        _ => false,
    }
}

fn format_request_error(error: reqwest::Error) -> String {
    let is_timeout = error.is_timeout();
    let mut details = Vec::new();
    let mut current: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(&error);
    while let Some(source) = current {
        let text = source.to_string();
        if !text.trim().is_empty() && !details.contains(&text) {
            details.push(text);
        }
        current = source.source();
    }
    let combined = details.join(" | ").to_ascii_lowercase();
    if combined.contains("proxy authorization required") || combined.contains("407") {
        return "代理身份验证失败（407），请检查代理用户名与密码是否正确。".into();
    }
    if is_timeout || combined.contains("timed out") {
        return "更新请求超时，请检查代理连接或稍后重试。".into();
    }
    if combined.contains("tunnel error") && combined.contains("unexpected end of file") {
        return "代理提前关闭了更新下载的连接。请检查网络与 npm 中的代理配置，或打开下载页面获取安装包。".into();
    }
    let summary = error.without_url().to_string();
    if combined.contains("certificate") || combined.contains("unknownissuer") {
        return format!(
            "更新请求 TLS 证书校验失败（如使用企业代理，请在代理配置中设置企业 CA 证书）：{}",
            details.last().cloned().unwrap_or(summary)
        );
    }
    if let Some(root) = details.last() {
        format!("{summary}（{root}）")
    } else {
        summary
    }
}

fn is_temporary_connection_error(error: &reqwest::Error) -> bool {
    use std::{error::Error, io::ErrorKind};

    if error.is_timeout() {
        return true;
    }
    let mut cause = error.source();
    while let Some(source) = cause {
        if source
            .downcast_ref::<std::io::Error>()
            .is_some_and(|error| {
                matches!(
                    error.kind(),
                    ErrorKind::BrokenPipe
                        | ErrorKind::ConnectionAborted
                        | ErrorKind::ConnectionRefused
                        | ErrorKind::ConnectionReset
                        | ErrorKind::UnexpectedEof
                )
            })
        {
            return true;
        }
        // hyper-util's CONNECT error reports EOF as a tunnel error without an io::Error.
        if matches!(
            source.to_string().as_str(),
            "tunnel error: unexpected end of file" | "connection closed before message completed"
        ) {
            return true;
        }
        cause = source.source();
    }
    false
}

struct UpdateHttp {
    primary: Client,
    fallback: Option<Client>,
}

impl UpdateHttp {
    async fn send(&self, url: &str, accept: Option<&str>) -> Result<Response, reqwest::Error> {
        let request = |client: &Client| {
            let request = client
                .get(url)
                .header(reqwest::header::USER_AGENT, UPDATER_USER_AGENT);
            match accept {
                Some(accept) => request.header(reqwest::header::ACCEPT, accept),
                None => request,
            }
        };
        match request(&self.primary).send().await {
            Err(error) if is_temporary_connection_error(&error) => {
                tokio::time::sleep(Duration::from_millis(200)).await;
                request(self.fallback.as_ref().unwrap_or(&self.primary))
                    .send()
                    .await
            }
            result => result,
        }
    }

    async fn get(&self, url: &str, accept: Option<&str>) -> Result<Response, String> {
        self.send(url, accept)
            .await
            .and_then(Response::error_for_status)
            .map_err(format_request_error)
    }
}

fn update_http(
    network: &UpdateNetwork,
    npm: bool,
    builder: impl Fn() -> ClientBuilder,
) -> Result<UpdateHttp, String> {
    let build = |network: &UpdateNetwork| {
        network
            .configure(builder(), npm)?
            .build()
            .map_err(|error| error.to_string())
    };
    let primary = build(network)?;
    let fallback = if npm {
        network
            .npm_proxy_fallback()
            .as_ref()
            .map(build)
            .transpose()?
    } else {
        None
    };
    Ok(UpdateHttp { primary, fallback })
}

fn metadata_client(network: &UpdateNetwork, npm: bool) -> Result<UpdateHttp, String> {
    // Keep User-Agent per-request instead of on ClientBuilder so reqwest/hyper-util preserves
    // standard Title-Case `Proxy-Authorization` headers on HTTPS CONNECT tunnels.
    update_http(network, npm, || {
        Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(15))
    })
}

fn matches_github_release(release: &GitHubRelease, beta: bool) -> bool {
    !release.draft
        && release.prerelease == beta
        && version_tag(&release.tag_name).is_some_and(|v| v.contains('-') == beta)
}

async fn github_release(client: &UpdateHttp, endpoint: &str) -> Result<GitHubRelease, String> {
    let accept = Some("application/vnd.github+json");
    if endpoint == "beta" {
        // GitHub /latest excludes pre-releases. Do not rely on the ordering of the list.
        let releases = client
            .get(&format!("{GITHUB_API}?per_page=100"), accept)
            .await?
            .json::<Vec<GitHubRelease>>()
            .await
            .map_err(format_request_error)?;
        return releases
            .into_iter()
            .filter(|release| matches_github_release(release, true))
            .max_by_key(|release| Version::parse(&release.tag_name).map(|v| v.key()))
            .ok_or_else(|| "No beta GitHub release".into());
    }
    let release = client
        .get(&format!("{GITHUB_API}/{endpoint}"), accept)
        .await?
        .json::<GitHubRelease>()
        .await
        .map_err(format_request_error)?;
    if !matches_github_release(&release, endpoint.contains("-beta.")) {
        return Err("Invalid GitHub release channel".into());
    }
    Ok(release)
}

async fn npm_release(
    client: &UpdateHttp,
    registry: &str,
    version: &str,
) -> Result<NpmRelease, String> {
    let release = client
        .get(&format!("{registry}/{version}"), None)
        .await?
        .json::<NpmRelease>()
        .await
        .map_err(format_request_error)?;
    verify_npm_release(release, version)
}

async fn configured_npm_release(
    client: &UpdateHttp,
    registry: &str,
    version: &str,
) -> Result<NpmRelease, String> {
    let accept = Some("application/json");
    let response = client
        .send(&format!("{registry}/{version}"), accept)
        .await
        .map_err(format_request_error)?;
    // Some Nexus repositories only serve the full package document, as requested by npm.
    let response = match response.status().as_u16() {
        400 | 404 | 405 => client.get(registry, accept).await?,
        _ => response.error_for_status().map_err(format_request_error)?,
    };
    match response
        .json::<ConfiguredNpmMetadata>()
        .await
        .map_err(format_request_error)?
    {
        ConfiguredNpmMetadata::Version(release) => verify_npm_release(release, version),
        ConfiguredNpmMetadata::Package(mut package) => {
            let resolved = match version {
                "latest" | "beta" => package
                    .tags
                    .remove(version)
                    .ok_or("镜像源缺少最新版本标签。")?,
                version => version.to_owned(),
            };
            if version_tag(&resolved) != Some(resolved.as_str()) {
                return Err("镜像源返回的版本号无效。".into());
            }
            let manifest = package
                .versions
                .remove(&resolved)
                .ok_or_else(|| format!("镜像源还没有 Termexo {resolved} 的版本信息。"))?;
            let release = serde_json::from_value(manifest)
                .map_err(|_| "镜像源没有返回完整的版本信息。".to_owned())?;
            verify_npm_release(verify_npm_release(release, &resolved)?, version)
        }
    }
}

fn verify_npm_release(release: NpmRelease, requested: &str) -> Result<NpmRelease, String> {
    if version_tag(&release.version) != Some(release.version.as_str())
        || match requested {
            "latest" => release.version.contains('-'),
            "beta" => !release.version.contains("-beta."),
            exact => release.version != exact,
        }
    {
        return Err("Invalid npm release version".into());
    }
    Ok(release)
}

pub(crate) async fn check_for_update(
    current: &str,
    prefer_china: bool,
    network: &UpdateNetwork,
    channel: UpdateChannel,
) -> Result<UpdateCheck, String> {
    let client = metadata_client(network, false)?;
    let npm_client = metadata_client(network, true)?;
    let prefers_npm = prefer_china || installation().via_npm;
    let check = |tag| check_release(current, prefers_npm, network, &client, &npm_client, tag);
    if channel == UpdateChannel::Stable {
        return check("latest").await;
    }
    let (stable, beta) = tokio::join!(check("latest"), check("beta"));
    match (stable, beta) {
        (Ok(stable), Ok(beta))
            if is_update_available(&stable.latest_version, &beta.latest_version) =>
        {
            Ok(beta)
        }
        (Ok(stable), _) => Ok(stable),
        (Err(_), beta) => beta,
    }
}

async fn check_release(
    current: &str,
    prefers_npm: bool,
    network: &UpdateNetwork,
    client: &UpdateHttp,
    npm_client: &UpdateHttp,
    tag: &str,
) -> Result<UpdateCheck, String> {
    let configured = match network.npm_registry.as_deref() {
        Some(registry) => configured_npm_release(npm_client, registry, tag).await.ok(),
        None => None,
    };
    let (github, npm) = if let Some(release) = configured {
        (None, Some(release))
    } else if prefers_npm {
        let npm = npm_release(npm_client, NPM_API, tag).await;
        match npm {
            Ok(npm) => {
                // Release notes are useful but an unreachable GitHub must not hide an npm release.
                (None, Some(npm))
            }
            Err(_) => (Some(github_release(client, tag).await?), None),
        }
    } else {
        match github_release(client, tag).await {
            Ok(github) => (Some(github), None),
            Err(_) => (None, Some(npm_release(npm_client, NPM_API, tag).await?)),
        }
    };

    let latest = github
        .as_ref()
        .and_then(|release| version_tag(&release.tag_name))
        .or_else(|| npm.as_ref().map(|release| release.version.as_str()))
        .unwrap_or(current);
    let installation = installation();
    let release_url = format!("{RELEASES_TAG}v{latest}");
    Ok(UpdateCheck {
        current_version: current.to_owned(),
        latest_version: latest.to_owned(),
        update_available: is_update_available(current, latest),
        release_notes: github
            .as_ref()
            .and_then(|release| release.body.clone())
            .or_else(|| {
                npm.as_ref()
                    .and_then(|release| release.termexo_release_notes.clone())
            })
            .filter(|notes| !notes.trim().is_empty()),
        release_url,
        published_at: github.and_then(|release| release.published_at),
        installed_via_npm: installation.via_npm,
        install_method: installation.package.install_method(),
    })
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadSource {
    Github,
    ChinaMirror,
    NpmRegistry,
    ConfiguredRegistry,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub source: DownloadSource,
    pub received: u64,
    pub total: Option<u64>,
    pub verifying: bool,
}

enum Checksum {
    Sha256(String),
    Sha512(Vec<u8>),
}

fn valid_sha256(digest: &str) -> bool {
    digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
}

struct Download {
    source: DownloadSource,
    url: String,
    alternate_url: Option<String>,
    checksum: Checksum,
    size: Option<u64>,
    embedded_installer: Option<String>,
}

fn github_download(release: GitHubRelease, version: &str, name: &str) -> Option<Download> {
    if version_tag(&release.tag_name) != Some(version) {
        return None;
    }
    let asset = release
        .assets
        .into_iter()
        .find(|asset| asset.name == name)?;
    let digest = asset.digest?.strip_prefix("sha256:")?.to_ascii_lowercase();
    if !valid_sha256(&digest) || !(1..=MAX_DOWNLOAD_BYTES).contains(&asset.size) {
        return None;
    }
    Some(Download {
        source: DownloadSource::Github,
        url: format!("{GITHUB_DOWNLOAD}/v{version}/{name}"),
        alternate_url: None,
        checksum: Checksum::Sha256(digest),
        size: Some(asset.size),
        embedded_installer: None,
    })
}

fn npm_download(
    release: &NpmRelease,
    version: &str,
    kind: PackageKind,
    name: &str,
    source: DownloadSource,
    registry: &str,
) -> Option<Download> {
    let digest = STANDARD
        .decode(release.dist.integrity.strip_prefix("sha512-")?)
        .ok()?;
    if digest.len() != 64 {
        return None;
    }
    let embedded_installer = if kind == PackageKind::Npm {
        None
    } else {
        let hash = release.termexo_installers.get(name)?;
        if !valid_sha256(hash) {
            return None;
        }
        Some(hash.to_ascii_lowercase())
    };
    let registry_archive = url::Url::parse(&format!("{registry}/-/termexo-{version}.tgz")).ok()?;
    let mut url = registry_archive.to_string();
    let mut alternate_url = None;
    if let (DownloadSource::ConfiguredRegistry, Some(advertised)) =
        (source, release.dist.tarball.as_deref())
    {
        let parsed = url::Url::parse(advertised).ok()?;
        if !matches!(parsed.scheme(), "http" | "https")
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            return None;
        }
        if parsed.origin() == registry_archive.origin() {
            if parsed != registry_archive {
                alternate_url = Some(url);
            }
            url = parsed.into();
        } else if registry_archive.scheme() == "http" || parsed.scheme() == "https" {
            // A Nexus reverse proxy can advertise an internal host or the upstream registry.
            // Try the configured repository first and retain legitimate alternate hosts.
            alternate_url = Some(parsed.into());
        }
    }
    Some(Download {
        source,
        url,
        alternate_url,
        checksum: Checksum::Sha512(digest),
        size: None,
        embedded_installer,
    })
}

pub(crate) struct StagedUpdate {
    pub version: String,
    pub package: PackageKind,
    pub file: PathBuf,
    pub directory: tempfile::TempDir,
}

pub(crate) async fn stage_update(
    cache: &Path,
    current: &str,
    version: &str,
    prefer_china: bool,
    network: &UpdateNetwork,
    channel: UpdateChannel,
    progress: impl Fn(DownloadProgress),
) -> Result<StagedUpdate, String> {
    if !channel.allows(version) || !is_update_available(current, version) {
        return Err("此版本已不可用于更新，请重新检查。".into());
    }
    let package = installation().package;
    let name = package
        .filename(version)
        .ok_or("当前安装方式请从发布页面更新。")?;
    let metadata = metadata_client(network, false)?;
    let npm_metadata = metadata_client(network, true)?;
    let tag = format!("tags/v{version}");
    let mut sources = Vec::new();
    if network.npm_registry.is_some() {
        sources.push(DownloadSource::ConfiguredRegistry);
    }
    sources.extend_from_slice(if prefer_china {
        &[
            DownloadSource::ChinaMirror,
            DownloadSource::Github,
            DownloadSource::NpmRegistry,
        ]
    } else {
        &[DownloadSource::Github, DownloadSource::NpmRegistry]
    });
    let downloader = download_client(network, false)?;
    let npm_downloader = download_client(network, true)?;
    tokio::fs::create_dir_all(cache)
        .await
        .map_err(|error| error.to_string())?;
    let mut failure = None;
    let mut metadata_failure = None;
    let mut npm = None;
    for source in sources {
        let candidate = match source {
            DownloadSource::ConfiguredRegistry => {
                let registry = network.npm_registry.as_deref().unwrap_or(NPM_API);
                configured_npm_release(&npm_metadata, registry, version)
                    .await
                    .map(|release| {
                        npm_download(&release, version, package, &name, source, registry)
                    })
            }
            DownloadSource::Github => github_release(&metadata, &tag)
                .await
                .map(|release| github_download(release, version, &name)),
            DownloadSource::ChinaMirror | DownloadSource::NpmRegistry => {
                let registry = if matches!(source, DownloadSource::ChinaMirror) {
                    NPM_MIRROR
                } else {
                    NPM_API
                };
                let release = match npm.as_ref() {
                    Some(release) => Ok(release),
                    // Cache successful metadata only. A temporary failure must not skip npm
                    // when it is tried again after GitHub.
                    None => npm_release(&npm_metadata, NPM_API, version)
                        .await
                        .map(|release| &*npm.insert(release)),
                };
                release
                    .map(|release| npm_download(release, version, package, &name, source, registry))
            }
        };
        let candidate = match candidate {
            Ok(Some(candidate)) => candidate,
            Ok(None) => continue,
            Err(error) => {
                tracing::warn!(?source, %error, "could not read update metadata");
                metadata_failure.get_or_insert(error);
                continue;
            }
        };
        let directory = tempfile::Builder::new()
            .prefix("termexo-update-")
            .tempdir_in(cache)
            .map_err(|error| error.to_string())?;
        let file = directory.path().join(&name);
        let client = if matches!(source, DownloadSource::Github) {
            &downloader
        } else {
            &npm_downloader
        };
        match download_candidate(client, &candidate, &file, &name, &progress).await {
            Ok(()) => {
                return Ok(StagedUpdate {
                    version: version.into(),
                    package,
                    file,
                    directory,
                })
            }
            Err(error) => {
                tracing::warn!(?source, %error, "could not download update package");
                failure = Some(error);
            }
        }
    }
    Err(failure
        .or(metadata_failure)
        .unwrap_or_else(|| "暂时没有可校验的安装包，请稍后重试或打开发布页面。".into()))
}

fn download_client(network: &UpdateNetwork, npm: bool) -> Result<UpdateHttp, String> {
    update_http(network, npm, || {
        Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(600))
    })
}

async fn download_candidate(
    client: &UpdateHttp,
    candidate: &Download,
    file: &Path,
    name: &str,
    progress: &impl Fn(DownloadProgress),
) -> Result<(), String> {
    let archive = file.with_file_name("download.tgz");
    let destination = if candidate.embedded_installer.is_some() {
        &archive
    } else {
        file
    };
    if let Err(error) = transfer(client, candidate, &candidate.url, destination, progress).await {
        let Some(alternate) = candidate.alternate_url.as_deref() else {
            return Err(error);
        };
        tracing::warn!(%error, "trying the alternate URL for the configured npm package");
        transfer(client, candidate, alternate, destination, progress).await?;
    }

    if let Some(hash) = candidate.embedded_installer.as_ref() {
        let hash = hash.clone();
        let file = file.to_owned();
        let name = name.to_owned();
        tokio::task::spawn_blocking(move || unpack_installer(&archive, &file, &name, &hash))
            .await
            .map_err(|error| error.to_string())??;
    }
    Ok(())
}

async fn transfer(
    client: &UpdateHttp,
    candidate: &Download,
    url: &str,
    destination: &Path,
    progress: &impl Fn(DownloadProgress),
) -> Result<(), String> {
    let source = candidate.source;
    progress(DownloadProgress {
        source,
        received: 0,
        total: candidate.size,
        verifying: false,
    });
    let mut response = client.get(url, None).await?;
    let total = candidate.size.or_else(|| response.content_length());
    if total.is_some_and(|size| !(1..=MAX_DOWNLOAD_BYTES).contains(&size)) {
        return Err("更新包大小无效。".into());
    }
    let mut file = tokio::fs::File::create(destination)
        .await
        .map_err(|error| error.to_string())?;
    let mut sha256 = Sha256::new();
    let mut sha512 = Sha512::new();
    let mut received = 0_u64;
    let mut last_notice = std::time::Instant::now();
    while let Some(bytes) = response.chunk().await.map_err(format_request_error)? {
        received += bytes.len() as u64;
        if received > total.unwrap_or(MAX_DOWNLOAD_BYTES) {
            return Err("更新包大小超出预期。".into());
        }
        match &candidate.checksum {
            Checksum::Sha256(_) => sha256.update(&bytes),
            Checksum::Sha512(_) => sha512.update(&bytes),
        }
        file.write_all(&bytes)
            .await
            .map_err(|error| error.to_string())?;
        if last_notice.elapsed() >= Duration::from_millis(150) {
            progress(DownloadProgress {
                source,
                received,
                total,
                verifying: false,
            });
            last_notice = std::time::Instant::now();
        }
    }
    file.flush().await.map_err(|error| error.to_string())?;
    progress(DownloadProgress {
        source,
        received,
        total: Some(received),
        verifying: true,
    });
    let valid = match &candidate.checksum {
        Checksum::Sha256(expected) => format!("{:x}", sha256.finalize()) == *expected,
        Checksum::Sha512(expected) => &sha512.finalize()[..] == expected.as_slice(),
    };
    if received == 0 || total.is_some_and(|size| size != received) || !valid {
        return Err("更新包校验失败。".into());
    }
    Ok(())
}

fn unpack_installer(
    archive: &Path,
    output: &Path,
    name: &str,
    expected: &str,
) -> Result<(), String> {
    use std::{fs::File, io, io::Read};
    let unpack = || -> io::Result<()> {
        let input = File::open(archive)?;
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(input));
        let wanted = format!("package/installers/{name}");
        for entry in archive.entries()? {
            let entry = entry?;
            if entry.path()?.as_ref() != Path::new(&wanted) {
                continue;
            }
            if !entry.header().entry_type().is_file() || entry.size() > MAX_DOWNLOAD_BYTES {
                return Err(io::Error::other("Invalid installer entry"));
            }
            // Read exactly one regular file into the trusted staging path. No archive-supplied
            // path, link, or permission is ever applied to disk.
            let mut reader = entry.take(MAX_DOWNLOAD_BYTES);
            let mut writer = File::create(output)?;
            io::copy(&mut reader, &mut writer)?;
            let mut input = File::open(output)?;
            let mut hash = Sha256::new();
            io::copy(&mut input, &mut hash)?;
            if format!("{:x}", hash.finalize()) == expected {
                return Ok(());
            }
            return Err(io::Error::other("Installer checksum mismatch"));
        }
        Err(io::Error::other("Installer is missing from the archive"))
    };
    unpack().map_err(|error| format!("无法读取已校验的安装包：{error}"))?;
    std::fs::remove_file(archive).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_versions_with_and_without_prefixes() {
        assert_eq!(
            Version::parse("v0.3.12"),
            Some(Version {
                core: [0, 3, 12],
                beta: None
            })
        );
        assert_eq!(
            Version::parse("0.3.12"),
            Some(Version {
                core: [0, 3, 12],
                beta: None
            })
        );
        assert_eq!(
            Version::parse("0.4.0-beta.1"),
            Some(Version {
                core: [0, 4, 0],
                beta: Some(1)
            })
        );
        assert_eq!(Version::parse("not-a-version"), None);
        assert_eq!(Version::parse(""), None);
    }

    #[test]
    fn compares_release_versions_numerically() {
        // A string comparison would rank 0.3.9 above 0.3.10 and hide the update.
        assert!(is_update_available("0.3.9", "0.3.10"));
        assert!(is_update_available("0.3.12", "0.4.0"));
        assert!(is_update_available("0.3.12", "1.0.0"));
        assert!(!is_update_available("0.3.12", "0.3.12"));
        assert!(!is_update_available("0.3.12", "0.3.11"));
        assert!(!is_update_available("1.0.0", "0.9.9"));
    }

    #[test]
    fn channel_and_version_order_prevent_downgrades() {
        let order = [
            "0.29.0",
            "0.30.0-beta.1",
            "0.30.0-beta.2",
            "0.30.0-beta.10",
            "0.30.0",
            "0.30.1-beta.1",
        ];
        for (i, current) in order.iter().enumerate() {
            for (j, candidate) in order.iter().enumerate() {
                assert_eq!(is_update_available(current, candidate), j > i);
            }
        }
        assert!(UpdateChannel::Beta.allows("1.0.0"));
        assert!(UpdateChannel::Beta.allows("1.0.0-beta.1"));
        assert!(!UpdateChannel::default().allows("1.0.0-beta.1"));
        for bad in [
            "0.3.0-beta",
            "v0.3.0-beta.1",
            "0.3.0-beta.0",
            "0.3.0-beta.01",
            "0.3.0-beta.1/path",
            "0.3.0-beta.1+dev",
            "1.2.3-rc.1",
            "1.2.3.4",
            "01.2.3",
        ] {
            assert!(!UpdateChannel::Beta.allows(bad), "{bad}");
        }
    }

    #[test]
    fn mismatched_tags_and_drafts_are_not_distributable() {
        let mut release: GitHubRelease = serde_json::from_value(serde_json::json!({
            "tag_name":"v1.0.0-beta.2","prerelease":true
        }))
        .unwrap();
        assert!(matches_github_release(&release, true));
        assert!(!matches_github_release(&release, false));
        release.draft = true;
        assert!(!matches_github_release(&release, true));
        release.draft = false;
        release.prerelease = false;
        assert!(!matches_github_release(&release, false));
        let npm = |v: &str| {
            serde_json::from_value(serde_json::json!({
                "version": v,"dist":{"integrity":"sha512-test"}
            }))
            .unwrap()
        };
        assert!(verify_npm_release(npm("1.0.0-beta.1"), "latest").is_err());
        assert!(verify_npm_release(npm("1.0.0"), "beta").is_err());
        assert!(verify_npm_release(npm("1.0.0-beta.1"), "1.0.0-beta.2").is_err());
    }

    #[test]
    fn treats_missing_components_as_zero() {
        assert!(!is_update_available("0.4.0", "0.4"));
        assert!(is_update_available("0.4", "0.4.1"));
    }

    #[cfg(windows)]
    #[test]
    fn recognizes_only_the_npm_wrapper_layout() {
        let prefix = Path::new("C:/Users/x/AppData/Roaming/npm");
        let payload = "node_modules/termexo/vendor/win32-x64/termexo.exe";
        let source = prefix.join(payload);
        let cached =
            Path::new("C:/Users/x/AppData/Local/Termexo/npm/1.2.3-win32-x64-abc/termexo.exe");
        let installed = Path::new("C:/Program Files/Termexo/termexo.exe");
        let npx = Path::new("C:/Users/x/AppData/Local/npm-cache/_npx/abc").join(payload);

        assert_eq!(windows_npm_install_prefix_from(&source, None), Some(prefix));
        assert_eq!(
            windows_npm_install_prefix_from(cached, Some(&source)),
            Some(prefix)
        );
        assert_eq!(windows_npm_install_prefix_from(cached, None), None);
        assert_eq!(
            windows_npm_install_prefix_from(installed, Some(&source)),
            None
        );
        assert_eq!(windows_npm_install_prefix_from(cached, Some(&npx)), None);
        assert_eq!(windows_npm_install_prefix_from(&npx, None), None);
    }

    #[test]
    fn package_names_match_release_assets_and_input_versions_are_stable() {
        assert_eq!(
            PackageKind::WindowsExe.filename("1.2.3").as_deref(),
            Some("Termexo_1.2.3_x64-setup.exe")
        );
        assert_eq!(
            PackageKind::WindowsMsi.filename("1.2.3").as_deref(),
            Some("Termexo_1.2.3_x64_en-US.msi")
        );
        assert_eq!(
            PackageKind::MacArm.filename("1.2.3").as_deref(),
            Some("Termexo_1.2.3_aarch64.dmg")
        );
        assert_eq!(
            PackageKind::LinuxAmd64.filename("1.2.3").as_deref(),
            Some("Termexo_1.2.3_amd64.deb")
        );
        assert_eq!(
            PackageKind::LinuxArm64.filename("1.2.3").as_deref(),
            Some("Termexo_1.2.3_arm64.deb")
        );
        assert_eq!(version_tag("v1.2.3"), Some("1.2.3"));
        assert_eq!(version_tag("1.2.3/../../latest"), None);
        assert_eq!(version_tag("v1.2.3-rc.1"), None);
    }

    #[test]
    fn mirror_needs_official_integrity_and_the_exact_installer_inventory() {
        let name = "Termexo_1.2.3_x64-setup.exe";
        let mut registry = NpmRelease {
            version: "1.2.3".into(),
            dist: NpmDistribution {
                integrity: "invalid".into(),
                tarball: None,
            },
            termexo_installers: HashMap::new(),
            termexo_release_notes: None,
        };
        assert!(npm_download(
            &registry,
            "1.2.3",
            PackageKind::Npm,
            name,
            DownloadSource::ChinaMirror,
            NPM_MIRROR
        )
        .is_none());
        registry.dist.integrity = format!("sha512-{}", STANDARD.encode([0; 64]));
        assert!(npm_download(
            &registry,
            "1.2.3",
            PackageKind::WindowsExe,
            name,
            DownloadSource::ChinaMirror,
            NPM_MIRROR
        )
        .is_none());
        registry
            .termexo_installers
            .insert(name.into(), "f".repeat(64));
        let mirror = npm_download(
            &registry,
            "1.2.3",
            PackageKind::WindowsExe,
            name,
            DownloadSource::ChinaMirror,
            NPM_MIRROR,
        )
        .unwrap();
        assert_eq!(
            mirror.url,
            "https://registry.npmmirror.com/termexo/-/termexo-1.2.3.tgz"
        );
        assert!(matches!(mirror.checksum, Checksum::Sha512(bytes) if bytes == [0; 64]));
        assert_eq!(mirror.embedded_installer, Some("f".repeat(64)));
    }

    #[tokio::test]
    async fn nexus_package_metadata_and_archive_stay_on_the_configured_proxy() {
        check_registry_channel("99.0.0", "99.0.0-beta.10").await;
        check_registry_channel("99.0.0", "99.1.0-beta.2").await;
    }

    async fn check_registry_channel(version: &str, beta: &str) {
        use axum::{
            http::{HeaderMap, Uri},
            routing::get,
            Json, Router,
        };
        use flate2::{write::GzEncoder, Compression};
        use std::sync::Mutex;

        let package = installation().package;
        let expected_version = if beta == "99.0.0-beta.10" {
            version
        } else {
            beta
        };
        let Some(name) = package.filename(expected_version) else {
            return;
        };
        let body = b"verified installer from configured registry";
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        let mut header = tar::Header::new_gnu();
        header.set_size(body.len() as u64);
        header.set_mode(0o644);
        tar.append_data(&mut header, format!("package/installers/{name}"), &body[..])
            .unwrap();
        let archive = tar.into_inner().unwrap().finish().unwrap();
        let expected = if package == PackageKind::Npm {
            archive.clone()
        } else {
            body.to_vec()
        };

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let registry = "http://nexus.invalid/repository/npm-public/";
        let mut metadata = serde_json::json!({
            "dist-tags": { "latest": version, "beta": beta },
            "versions": {
                (version): {"version":version, "dist":{"integrity":"sha512-test"}, "termexoReleaseNotes":"Registry release notes"},
                (beta): {"version":beta, "dist":{"integrity":"sha512-test"}},
                "98.0.0": { "version": "98.0.0", "dist": { "shasum": "old metadata" } },
            }
        });
        metadata["versions"][expected_version] = serde_json::json!({
            "version": expected_version,
            "dist": {
                "integrity": format!("sha512-{}", STANDARD.encode(Sha512::digest(&archive))),
                "tarball": format!("https://registry.npmjs.org/termexo/-/termexo-{expected_version}.tgz")
            },
            "termexoInstallers": { name.clone(): format!("{:x}", Sha256::digest(body)) },
            "termexoReleaseNotes": "Registry release notes"
        });
        let app = Router::new()
            .route(
                "/repository/npm-public/termexo",
                get(move |uri: Uri, headers: HeaderMap| {
                    assert_eq!(uri.host(), Some("nexus.invalid"));
                    assert_eq!(headers["proxy-authorization"], "Basic dXBkYXRlcjp0ZXN0");
                    let metadata = metadata.clone();
                    async move { Json(metadata) }
                }),
            )
            .route(
                &format!("/repository/npm-public/termexo/-/termexo-{expected_version}.tgz"),
                get(move |uri: Uri, headers: HeaderMap| {
                    assert_eq!(uri.host(), Some("nexus.invalid"));
                    assert_eq!(headers["proxy-authorization"], "Basic dXBkYXRlcjp0ZXN0");
                    let archive = archive.clone();
                    async move { archive }
                }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let profile = serde_json::from_value(serde_json::json!({
            "id": "updates", "name": "Updates", "scope": "global",
            "enabled": true, "isDefault": true, "npmRegistry": registry,
            "httpProxy": format!("http://{address}"), "httpsProxy": format!("http://{address}"),
            "proxyUsername": "updater", "noProxy": "localhost",
            "npmStrictSsl": true, "hasCredential": false
        }))
        .unwrap();
        let network = UpdateNetwork::from_profile(Some(&profile), Some("test"), true).unwrap();
        let checked = check_for_update("0.0.0", false, &network, UpdateChannel::Stable)
            .await
            .unwrap();
        assert_eq!(checked.latest_version, version);
        let opted_in = check_for_update("99.0.0-beta.11", false, &network, UpdateChannel::Beta)
            .await
            .unwrap();
        assert_eq!(opted_in.latest_version, expected_version);
        assert!(opted_in.update_available);
        let switched = check_for_update("99.1.0-beta.1", false, &network, UpdateChannel::Stable)
            .await
            .unwrap();
        assert!(!switched.update_available);
        assert!(stage_update(
            Path::new("."),
            "0.0.0",
            beta,
            false,
            &network,
            UpdateChannel::Stable,
            |_| {}
        )
        .await
        .is_err());
        assert!(checked.update_available);
        assert_eq!(
            checked.release_notes.as_deref(),
            Some("Registry release notes")
        );
        let cache = tempfile::tempdir().unwrap();
        let notices = Mutex::new(Vec::new());
        let staged = stage_update(
            cache.path(),
            "0.0.0",
            &opted_in.latest_version,
            false,
            &network,
            UpdateChannel::Beta,
            |event| {
                notices.lock().unwrap().push(event);
            },
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(staged.file).unwrap(), expected);
        assert!(notices
            .lock()
            .unwrap()
            .iter()
            .all(|event| matches!(event.source, DownloadSource::ConfiguredRegistry)));
        assert!(configured_npm_release(
            &metadata_client(&network, true).unwrap(),
            network.npm_registry.as_deref().unwrap(),
            "98.0.0"
        )
        .await
        .is_err());
        server.abort();
    }

    #[test]
    fn configured_archive_urls_still_require_integrity_and_a_network_url() {
        let mut release = NpmRelease {
            version: "1.2.3".into(),
            dist: NpmDistribution {
                integrity: format!("sha512-{}", STANDARD.encode([0; 64])),
                tarball: Some("file:///untrusted.tgz".into()),
            },
            termexo_installers: HashMap::new(),
            termexo_release_notes: None,
        };
        let candidate = |release: &NpmRelease| {
            npm_download(
                release,
                "1.2.3",
                PackageKind::Npm,
                "termexo-1.2.3.tgz",
                DownloadSource::ConfiguredRegistry,
                "https://packages.example/termexo",
            )
        };
        assert!(candidate(&release).is_none());
        release.dist.tarball = Some("https://packages.example/storage/custom.tgz".into());
        assert_eq!(
            candidate(&release).unwrap().url,
            "https://packages.example/storage/custom.tgz"
        );
        release.dist.tarball =
            Some("http://nexus-internal:8081/termexo/-/termexo-1.2.3.tgz".into());
        let behind_reverse_proxy = candidate(&release).unwrap();
        assert_eq!(
            behind_reverse_proxy.url,
            "https://packages.example/termexo/-/termexo-1.2.3.tgz"
        );
        assert!(behind_reverse_proxy.alternate_url.is_none());
        release.dist.integrity = "invalid".into();
        assert!(candidate(&release).is_none());
    }

    #[test]
    fn extracts_only_the_requested_verified_installer() {
        use flate2::{write::GzEncoder, Compression};
        use std::fs;

        let temp = tempfile::tempdir().unwrap();
        let archive = temp.path().join("termexo.tgz");
        let output = temp.path().join("update.exe");
        let encoder = GzEncoder::new(fs::File::create(&archive).unwrap(), Compression::fast());
        let mut tar = tar::Builder::new(encoder);
        let body = b"test installer";
        let mut header = tar::Header::new_gnu();
        header.set_size(body.len() as u64);
        header.set_mode(0o644);
        tar.append_data(&mut header, "package/installers/update.exe", &body[..])
            .unwrap();
        tar.into_inner().unwrap().finish().unwrap();

        assert!(unpack_installer(&archive, &output, "missing.exe", &"0".repeat(64)).is_err());
        assert!(!output.exists());
        assert!(unpack_installer(&archive, &output, "update.exe", &"0".repeat(64)).is_err());
        let expected = format!("{:x}", Sha256::digest(body));
        unpack_installer(&archive, &output, "update.exe", &expected).unwrap();
        assert_eq!(fs::read(output).unwrap(), body);
        assert!(!archive.exists());
    }

    #[tokio::test]
    async fn download_retries_a_closed_npm_tunnel_through_the_configured_https_proxy() {
        use axum_server::{
            accept::Accept,
            tls_rustls::{RustlsAcceptor, RustlsConfig},
        };
        use std::sync::Arc;
        use tokio::io::{AsyncBufReadExt, BufReader};
        use tokio::net::TcpListener;

        const HOST: &str = "registry.invalid";
        const BODY: &[u8] = b"verified";
        let broken_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let working_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let profile = serde_json::from_value(serde_json::json!({
            "id": "updates", "name": "Updates", "scope": "global",
            "enabled": true, "isDefault": true, "hasCredential": false, "npmStrictSsl": true,
            "noProxy": "localhost",
            "npmHttpsProxy": format!("http://{}", broken_proxy.local_addr().unwrap()),
            "httpsProxy": format!("http://{}", working_proxy.local_addr().unwrap()),
        }))
        .unwrap();
        let network = UpdateNetwork::from_profile(Some(&profile), None, true).unwrap();
        let certified = rcgen::generate_simple_self_signed(vec![HOST.into()]).unwrap();
        let trusted = reqwest::Certificate::from_pem(certified.cert.pem().as_bytes()).unwrap();
        let tls = rustls::ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![certified.cert.der().clone()],
            rustls::pki_types::PrivatePkcs8KeyDer::from(certified.signing_key.serialize_der())
                .into(),
        )
        .unwrap();
        let broken = tokio::spawn(async move {
            let (stream, _) = broken_proxy.accept().await.unwrap();
            read_test_connect(stream).await;
            // Drop the socket before replying to CONNECT, as in the reported tunnel EOF.
        });
        let working = tokio::spawn(async move {
            let (stream, _) = working_proxy.accept().await.unwrap();
            let mut stream = read_test_connect(stream).await;
            stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            let (stream, ()) = RustlsAcceptor::new(RustlsConfig::from_config(Arc::new(tls)))
                .accept(stream, ())
                .await
                .unwrap();
            let mut stream = BufReader::new(stream);
            let mut request = String::new();
            stream.read_line(&mut request).await.unwrap();
            assert!(request.starts_with("GET /termexo.tgz "));
            stream
                .get_mut()
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            stream.get_mut().write_all(BODY).await.unwrap();
            stream.get_mut().shutdown().await.unwrap();
        });
        let client = update_http(&network, true, || {
            Client::builder()
                .tls_certs_merge([trusted.clone()])
                .timeout(Duration::from_secs(4))
        })
        .unwrap();
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("termexo.tgz");
        let candidate = Download {
            source: DownloadSource::ChinaMirror,
            url: format!("https://{HOST}/termexo.tgz"),
            alternate_url: None,
            checksum: Checksum::Sha512(Sha512::digest(BODY).to_vec()),
            size: Some(BODY.len() as u64),
            embedded_installer: None,
        };
        transfer(&client, &candidate, &candidate.url, &file, &|_| {})
            .await
            .unwrap();
        assert_eq!(std::fs::read(file).unwrap(), BODY);
        broken.await.unwrap();
        working.await.unwrap();
    }

    async fn read_test_connect(stream: tokio::net::TcpStream) -> tokio::net::TcpStream {
        use tokio::io::{AsyncBufReadExt, BufReader};

        let mut stream = BufReader::new(stream);
        let mut line = String::new();
        stream.read_line(&mut line).await.unwrap();
        assert!(line.starts_with("CONNECT registry.invalid:443 "));
        loop {
            line.clear();
            if stream.read_line(&mut line).await.unwrap() == 0 || line == "\r\n" {
                break;
            }
        }
        stream.into_inner()
    }

    #[tokio::test]
    async fn transfer_rejects_corrupt_bytes_before_a_verified_fallback() {
        use axum::{routing::get, Router};
        use std::sync::Mutex;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new()
            .route("/mirror", get(|| async { "bad data" }))
            .route("/origin", get(|| async { "verified" }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("download.tgz");
        let client = UpdateHttp {
            primary: Client::builder().no_proxy().build().unwrap(),
            fallback: None,
        };
        let hash = Sha512::digest(b"verified").to_vec();
        let notices = Mutex::new(Vec::new());
        let progress = |event: DownloadProgress| notices.lock().unwrap().push(event);
        let mut candidate = Download {
            source: DownloadSource::ChinaMirror,
            url: format!("http://{address}/mirror"),
            alternate_url: None,
            checksum: Checksum::Sha512(hash),
            size: Some(8),
            embedded_installer: None,
        };
        assert!(
            transfer(&client, &candidate, &candidate.url, &file, &progress)
                .await
                .is_err()
        );
        candidate.source = DownloadSource::NpmRegistry;
        candidate.url = format!("http://{address}/origin");
        transfer(&client, &candidate, &candidate.url, &file, &progress)
            .await
            .unwrap();
        assert_eq!(std::fs::read(file).unwrap(), b"verified");
        let notices = notices.into_inner().unwrap();
        assert!(notices.last().unwrap().verifying);
        assert!(matches!(
            notices.last().unwrap().source,
            DownloadSource::NpmRegistry
        ));
        server.abort();
    }

    #[test]
    fn never_offers_an_update_for_an_unparseable_version() {
        assert!(!is_update_available("0.3.12", "nightly"));
        assert!(!is_update_available("unknown", "0.4.0"));
    }
}
