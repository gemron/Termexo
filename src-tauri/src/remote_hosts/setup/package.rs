//! Installer assets are pinned with the desktop build. Never execute the contents of an
//! arbitrary user-supplied URL or unpack archive paths onto the desktop.
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path, time::Duration};

pub(super) const VERSION: &str = "0.27.0";
const LIMIT: usize = 64 * 1024 * 1024;

fn asset(arch: &str) -> Result<(&'static str, &'static str), &'static str> {
    match arch {
        "aarch64" => Ok((
            "arm64",
            "8d14313ec4be0e3f71d894996137db05f00ac0c1799fede8f3f221e406993309",
        )),
        "x86_64" => Ok((
            "x64",
            "2ba4f993cdb0fbd6bb4dd47fc664d32e7cb1909e79fec33717dbd52ca4ff78ea",
        )),
        _ => Err("platform"),
    }
}

pub(super) async fn download(arch: &str) -> Result<Vec<u8>, &'static str> {
    let (cpu, digest) = asset(arch)?;
    let url = format!("https://github.com/gemron/Termexo/releases/download/v{VERSION}/Termexo-server_{VERSION}_linux_{cpu}_musl.tar.gz");
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| "download")?
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| "download")?;
    let mut archive = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "download")? {
        if archive.len() + chunk.len() > LIMIT {
            return Err("hash");
        }
        archive.extend_from_slice(&chunk);
    }
    tokio::task::spawn_blocking(move || extract(&archive, digest))
        .await
        .map_err(|_| "hash")?
}

fn extract(bytes: &[u8], digest: &str) -> Result<Vec<u8>, &'static str> {
    if format!("{:x}", Sha256::digest(bytes)) != digest {
        return Err("hash");
    }
    let mut archive = tar::Archive::new(GzDecoder::new(bytes));
    for entry in archive.entries().map_err(|_| "hash")? {
        let mut entry = entry.map_err(|_| "hash")?;
        if entry.path().map_err(|_| "hash")?.as_ref()
            == Path::new("artifacts/server/termexo-server")
            && entry.header().entry_type().is_file()
            && (1..=LIMIT as u64).contains(&entry.size())
        {
            let mut binary = Vec::new();
            entry.read_to_end(&mut binary).map_err(|_| "hash")?;
            return Ok(binary);
        }
    }
    Err("hash")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_unverified_packages() {
        assert_eq!(asset("mips"), Err("platform"));
        assert_eq!(extract(b"bad", asset("aarch64").unwrap().1), Err("hash"));
    }

    #[test]
    fn extracts_only_the_verified_server_file() {
        use flate2::{write::GzEncoder, Compression};
        let build = |path: &str, payload: &[u8]| {
            let mut tar_builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
            let mut header = tar::Header::new_gnu();
            header.set_size(payload.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            tar_builder.append_data(&mut header, path, payload).unwrap();
            let archive = tar_builder.into_inner().unwrap().finish().unwrap();
            let digest = format!("{:x}", Sha256::digest(&archive));
            (archive, digest)
        };
        let (good, good_digest) = build("artifacts/server/termexo-server", b"\x7fELFtermexo");
        assert_eq!(extract(&good, &good_digest), Ok(b"\x7fELFtermexo".to_vec()));
        let (wrong_path, wrong_digest) = build("other/termexo-server", b"\x7fELFtermexo");
        assert_eq!(extract(&wrong_path, &wrong_digest), Err("hash"));
    }
    #[tokio::test]
    #[ignore = "downloads both pinned GitHub release archives"]
    async fn verifies_published_archives() {
        for arch in ["aarch64", "x86_64"] {
            let bin = download(arch).await.unwrap();
            assert!(bin.starts_with(b"\x7fELF"));
            assert_eq!(bin[18], if arch == "aarch64" { 183 } else { 62 });
        }
    }
}
