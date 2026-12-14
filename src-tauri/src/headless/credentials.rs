//! No session bus is needed on a server. Keep secrets out of the workspace
//! database and bind each encrypted record to its original target.
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::config::ConfigError;

const NONCE_BYTES: usize = 12;

pub struct CredentialStore {
    directory: PathBuf,
    cipher: Aes256Gcm,
}

fn error(message: impl std::fmt::Display) -> ConfigError {
    ConfigError::Server(message.to_string())
}

impl CredentialStore {
    pub fn open(root: &Path, key_file: &Path, initialize: bool) -> Result<Self, ConfigError> {
        let directory = root.join("credentials");
        let key = match fs::read(key_file) {
            Ok(key) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = fs::metadata(key_file).map_err(error)?.permissions().mode();
                    if mode & 0o077 != 0 {
                        return Err(error("master key must be private (chmod 600)"));
                    }
                }
                key
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound && initialize && !directory.exists() => {
                let bytes = Aes256Gcm::generate_key(&mut OsRng);
                let parent = key_file
                    .parent()
                    .ok_or_else(|| error("invalid master key path"))?;
                let mut file = NamedTempFile::new_in(parent).map_err(error)?;
                file.write_all(&bytes).map_err(error)?;
                file.as_file().sync_all().map_err(error)?;
                file.persist_noclobber(key_file).map_err(error)?;
                bytes.to_vec()
            }
            Err(e) => {
                return Err(error(format!(
                    "cannot read master key {}: {e}",
                    key_file.display()
                )))
            }
        };
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| error("invalid master key"))?;
        if initialize {
            fs::create_dir_all(&directory).map_err(error)?;
        }
        Ok(Self { directory, cipher })
    }

    fn path(&self, target: &str) -> PathBuf {
        self.directory
            .join(data_encoding::HEXLOWER.encode(&Sha256::digest(target.as_bytes())))
    }

    pub fn set(&self, target: &str, secret: &str) -> Result<(), ConfigError> {
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let encrypted = self
            .cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: secret.as_bytes(),
                    aad: target.as_bytes(),
                },
            )
            .map_err(|_| error("cannot encrypt credential"))?;
        let mut file = NamedTempFile::new_in(&self.directory).map_err(error)?;
        file.write_all(&nonce)
            .and_then(|_| file.write_all(&encrypted))
            .map_err(error)?;
        file.as_file().sync_all().map_err(error)?;
        file.persist(self.path(target)).map_err(error)?;
        Ok(())
    }

    pub fn get_optional(&self, target: &str) -> Result<Option<String>, ConfigError> {
        let record = match fs::read(self.path(target)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(error(e)),
        };
        let (nonce, msg) = record
            .split_at_checked(NONCE_BYTES)
            .ok_or_else(|| error("truncated credential"))?;
        let plain = self
            .cipher
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg,
                    aad: target.as_bytes(),
                },
            )
            .map_err(|_| {
                error("cannot decrypt credential, check the master key and data directory")
            })?;
        String::from_utf8(plain).map(Some).map_err(error)
    }

    pub fn get(&self, target: &str) -> Result<String, ConfigError> {
        self.get_optional(target)?
            .ok_or_else(|| error("credential not found"))
    }

    pub fn contains(&self, target: &str) -> Result<bool, ConfigError> {
        self.get_optional(target).map(|v| v.is_some())
    }

    pub fn delete(&self, target: &str) {
        if let Err(e) = fs::remove_file(self.path(target)) {
            if e.kind() != io::ErrorKind::NotFound {
                tracing::warn!(%e, "cannot delete credential");
            }
        }
    }
}

#[cfg(test)]
impl CredentialStore {
    pub fn for_test(root: &Path) -> Self {
        Self::open(root, &root.join("master.key"), true).unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_survive_restarts_but_cannot_be_swapped_or_silently_reset() {
        let root = tempfile::tempdir().unwrap();
        let key = root.path().join("master.key");
        let store = CredentialStore::open(root.path(), &key, true).unwrap();
        store.set("one", "private credential").unwrap();
        let record = fs::read(store.path("one")).unwrap();
        assert!(!String::from_utf8_lossy(&record).contains("private credential"));
        fs::write(store.path("two"), record).unwrap();
        assert!(store.get("two").is_err());
        let reopened = CredentialStore::open(root.path(), &key, false).unwrap();
        assert_eq!(reopened.get("one").unwrap(), "private credential");
        reopened.set("one", "new").unwrap();
        assert_eq!(store.get("one").unwrap(), "new");
        reopened.delete("one");
        assert!(!store.contains("one").unwrap());
        fs::remove_file(&key).unwrap();
        assert!(CredentialStore::open(root.path(), &key, true).is_err());
    }
}
