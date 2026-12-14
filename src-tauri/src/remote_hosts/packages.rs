//! Resolve the vendor's native npm package on the *sending* desktop. Neither
//! the registry nor the download URL is supplied by the remote machine.
use std::{
    fs::File,
    io::{Read, Seek, Write},
    path::Path,
    time::Duration,
};

use data_encoding::{BASE64, HEXLOWER};
use serde::Deserialize;
use sha2::{Digest, Sha256, Sha512};

use super::transfer::Progress;
use crate::agent_transfer::{Agent, Target, MAX_BYTES};

const REGISTRY: &str = "https://registry.npmjs.org";
const CODEX: &str = "@openai/codex";
const CLAUDE: &str = "@anthropic-ai/claude-code";

#[derive(Deserialize)]
struct Package {
    name: String,
    version: String,
    dist: Distribution,
}

#[derive(Deserialize)]
struct Distribution {
    tarball: String,
    integrity: String,
}

pub(super) struct PackageFile {
    pub file: File,
    pub size: u64,
    pub sha256: String,
}

impl PackageFile {
    /// The receiver stages the source and new installation together. The prior
    /// version is already accounted for in the available space on that volume.
    pub fn check_space(&mut self, available: Option<u64>) -> Result<(), String> {
        let mut magic = [0; 2];
        self.file.rewind().map_err(|e| e.to_string())?;
        self.file
            .read_exact(&mut magic)
            .map_err(|_| "安装包不完整。")?;
        let expanded = if magic == [0x1f, 0x8b] {
            // ISIZE is the uncompressed size modulo 2^32. It is only an
            // estimate here. The receiver enforces its own decompression cap.
            if self.size < 18 {
                return Err("gzip 安装包不完整。".into());
            }
            self.file
                .seek(std::io::SeekFrom::End(-4))
                .map_err(|e| e.to_string())?;
            let mut bytes = [0; 4];
            self.file
                .read_exact(&mut bytes)
                .map_err(|_| "无法读取安装包长度。")?;
            u32::from_le_bytes(bytes) as u64
        } else {
            self.size
        };
        self.file.rewind().map_err(|e| e.to_string())?;
        if expanded == 0 || expanded > crate::agent_transfer::MAX_UNPACKED {
            return Err("安装包展开后的大小无效或超过 1 GiB。".into());
        }
        if let Some(free) = available {
            let required = self.size + expanded;
            let mib = 1024 * 1024;
            if free < required {
                return Err(format!(
                    "远端空间不足，安装预计需要 {} MiB，当前可用 {} MiB。请释放空间后重试。",
                    required.div_ceil(mib),
                    free / mib
                ));
            }
        }
        Ok(())
    }
}

async fn metadata(client: &reqwest::Client, name: &str, version: &str) -> Result<Package, String> {
    let mut response = client
        .get(format!("{REGISTRY}/{name}/{version}"))
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| format!("本机无法读取官方包信息：{e}"))?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if body.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("软件包元数据过大。".into());
        }
        body.extend_from_slice(&chunk);
    }
    let package: Package = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
    if package.name != name
        || (version != "latest" && package.version != version)
        || package.version.is_empty()
        || package.version.len() > 100
        || !package
            .version
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
    {
        return Err("官方包的名称或版本校验失败。".into());
    }
    Ok(package)
}

fn check_distribution(package: &Package) -> Result<Vec<u8>, String> {
    let name = package.name.rsplit('/').next().unwrap_or("");
    let expected = format!(
        "{REGISTRY}/{}/-/{name}-{}.tgz",
        package.name, package.version
    );
    if package.dist.tarball != expected {
        return Err("官方安装包下载地址不匹配。".into());
    }
    package
        .dist
        .integrity
        .strip_prefix("sha512-")
        .and_then(|s| BASE64.decode(s.as_bytes()).ok())
        .filter(|bytes| bytes.len() == 64)
        .ok_or_else(|| "官方包缺少有效的 SHA-512 校验信息。".into())
}

pub(super) async fn download(
    agent: Agent,
    target: &Target,
    progress: &Progress,
) -> Result<PackageFile, String> {
    let platform = target.package_platform(agent)?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
        .timeout(Duration::from_secs(1200))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let package = match agent {
        Agent::Codex => {
            let stable = metadata(&client, CODEX, "latest").await?;
            metadata(&client, CODEX, &format!("{}-{platform}", stable.version)).await?
        }
        Agent::Claude => metadata(&client, &format!("{CLAUDE}-{platform}"), "latest").await?,
    };
    let expected = check_distribution(&package)?;
    let mut response = client
        .get(&package.dist.tarball)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| format!("本机下载失败：{e}"))?;
    let total = response.content_length().unwrap_or(0);
    if total > MAX_BYTES {
        return Err("官方安装包超过 512 MiB。".into());
    }
    let mut file = tempfile::tempfile().map_err(|e| e.to_string())?;
    let mut integrity = Sha512::new();
    let mut sha256 = Sha256::new();
    let mut size = 0;
    let mut next = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("本机下载中断：{e}"))?
    {
        size += chunk.len() as u64;
        if size > MAX_BYTES {
            return Err("官方安装包超过 512 MiB。".into());
        }
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        integrity.update(&chunk);
        sha256.update(&chunk);
        if size >= next {
            progress("download", size, total);
            next = size + 512 * 1024;
        }
    }
    if size == 0 || integrity.finalize()[..] != expected {
        return Err("官方包 SHA-512 校验失败，未发送。".into());
    }
    file.rewind().map_err(|e| e.to_string())?;
    Ok(PackageFile {
        file,
        size,
        sha256: HEXLOWER.encode(&sha256.finalize()),
    })
}

pub(super) fn local(path: &Path, agent: Agent, target: &Target) -> Result<PackageFile, String> {
    let mut file = File::open(path).map_err(|e| format!("无法打开所选文件：{e}"))?;
    let info = file.metadata().map_err(|e| e.to_string())?;
    if !info.is_file() || !(1..=MAX_BYTES).contains(&info.len()) {
        return Err("请选择不超过 512 MiB 的离线安装包。".into());
    }
    crate::agent_transfer::check_local_file(&mut file, agent, target)?;
    file.rewind().map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    let size = std::io::copy(
        &mut Read::by_ref(&mut file).take(MAX_BYTES + 1),
        &mut digest,
    )
    .map_err(|e| e.to_string())?;
    if size != info.len() {
        return Err("文件已变更，请重新选择安装包。".into());
    }
    file.rewind().map_err(|e| e.to_string())?;
    Ok(PackageFile {
        file,
        size,
        sha256: HEXLOWER.encode(&digest.finalize()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_staging_space_before_upload_and_rewinds_the_package() {
        let mut file = tempfile::tempfile().unwrap();
        let mut contents = [0; 32];
        contents[..2].copy_from_slice(&[0x1f, 0x8b]);
        contents[28..].copy_from_slice(&128u32.to_le_bytes());
        file.write_all(&contents).unwrap();
        let mut package = PackageFile {
            file,
            size: 32,
            sha256: String::new(),
        };
        assert!(package
            .check_space(Some(159))
            .unwrap_err()
            .contains("空间不足"));
        package.check_space(Some(160)).unwrap();
        assert_eq!(package.file.stream_position().unwrap(), 0);
        package.check_space(None).unwrap();
        package.file.write_all(b"MZ").unwrap();
        assert!(package.check_space(Some(63)).is_err());
        package.check_space(Some(64)).unwrap();
    }
    #[test]
    fn vendor_urls_and_sha512_are_checked_before_downloading() {
        let mut p = Package {
            name: CODEX.into(),
            version: "1.0.0-linux-arm64".into(),
            dist: Distribution {
                tarball: format!("{REGISTRY}/{CODEX}/-/codex-1.0.0-linux-arm64.tgz"),
                integrity: format!("sha512-{}", BASE64.encode(&[7; 64])),
            },
        };
        assert!(check_distribution(&p).is_ok());
        p.dist.tarball.push_str("?token=other");
        assert!(check_distribution(&p).is_err());
        p.dist.tarball = format!("{REGISTRY}/{CODEX}/-/codex-1.0.0-linux-arm64.tgz");
        p.dist.integrity = "sha512-AAAA".into();
        assert!(check_distribution(&p).is_err());
    }
}
