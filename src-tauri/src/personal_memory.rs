//! A user-owned, optional Markdown directory. Nothing here is exported through MCP.
use crate::database::WorkspaceDatabase;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, Metadata};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

const SETTING: &str = "personal_memory_dir";
const INVALID_PATH: &str = "memory.invalidPath";
// This lock spans reading the configured root and the compare-and-replace, including
// for full-control remote windows. No context is cached across calls.
pub static FILES: Mutex<()> = Mutex::new(());
type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub directory: String,
    pub default_directory: String,
    pub inside_git_repo: bool,
    pub exists: bool,
    pub cleanup_pending: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    #[serde(flatten)]
    pub location: Location,
    pub me: Document,
    pub project: Option<Document>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_ids: Option<Vec<String>>,
}

#[derive(Serialize, Debug)]
pub struct Warning {
    pub line: usize,
    pub message: &'static str,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub content: String,
    pub sha256: Option<String>,
    pub mtime_ms: Option<u64>,
    pub review_on: Option<String>,
    pub warnings: Vec<Warning>,
}

#[derive(Serialize, Debug)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Save {
    Saved {
        document: Document,
    },
    Conflict {
        disk_content: String,
        disk_hash: Option<String>,
        disk_mtime_ms: Option<u64>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Move,
    Switch,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Target {
    Personal(Personal),
    Project {
        #[serde(alias = "projectId")]
        project_id: String,
    },
}

#[derive(Deserialize)]
pub enum Personal {
    #[serde(rename = "me")]
    Me,
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn default_dir() -> Result<PathBuf> {
    crate::platform::home_dir()
        .map(|path| path.join("TermexoMemory"))
        .ok_or_else(|| INVALID_PATH.into())
}

fn valid_id(id: &str) -> bool {
    if !(1..=64).contains(&id.len())
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return false;
    }
    let reserved = id.to_ascii_uppercase();
    !matches!(reserved.as_str(), "AUX" | "CON" | "PRN" | "NUL")
        && !(reserved.len() == 4
            && (reserved.starts_with("LPT") || reserved.starts_with("COM"))
            && reserved.as_bytes()[3].is_ascii_digit())
}

fn checked_metadata(path: &Path) -> Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err(INVALID_PATH.into());
                }
            }
            if meta.file_type().is_symlink() || !(meta.is_dir() || meta.is_file()) {
                return Err(INVALID_PATH.into());
            }
            Ok(Some(meta))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(error(e)),
    }
}

fn check_root(root: &Path) -> Result<()> {
    if !root.is_absolute()
        || root.parent().is_none()
        || root.components().any(|c| matches!(c, Component::ParentDir))
    {
        return Err(INVALID_PATH.into());
    }
    #[cfg(windows)]
    if !matches!(root.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err(INVALID_PATH.into());
    }
    for part in root.ancestors().collect::<Vec<_>>().into_iter().rev() {
        // macOS uses system aliases for /tmp and /var. Only allow these as ancestors.
        #[cfg(target_os = "macos")]
        if part != root && (part == Path::new("/tmp") || part == Path::new("/var")) {
            continue;
        }
        if checked_metadata(part)?.is_some_and(|meta| !meta.is_dir()) {
            return Err(INVALID_PATH.into());
        }
    }
    Ok(())
}

fn check_child(root: &Path, path: &Path, directory: bool) -> Result<bool> {
    if !path.starts_with(root) {
        return Err(INVALID_PATH.into());
    }
    let Some(meta) = checked_metadata(path)? else {
        return Ok(false);
    };
    if meta.is_dir() != directory
        || !path
            .canonicalize()
            .map_err(error)?
            .starts_with(root.canonicalize().map_err(error)?)
    {
        return Err(INVALID_PATH.into());
    }
    Ok(true)
}

fn file(root: &Path, id: Option<&str>) -> Result<PathBuf> {
    check_root(root)?;
    let path = if let Some(id) = id {
        if !valid_id(id) {
            return Err(INVALID_PATH.into());
        }
        let dir = root.join("projects");
        check_child(root, &dir, true)?;
        dir.join(format!("{id}.md"))
    } else {
        root.join("ME.md")
    };
    check_child(root, &path, false)?;
    Ok(path)
}

pub fn active(db: &WorkspaceDatabase) -> Result<PathBuf> {
    match db
        .read_app_setting(SETTING)
        .map_err(error)?
        .filter(|s| !s.is_empty())
    {
        Some(path) => Ok(PathBuf::from(path)),
        None => default_dir(),
    }
}

pub fn target(value: Option<String>) -> Result<PathBuf> {
    match value.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        None | Some("~/TermexoMemory") => default_dir(),
        Some(value) => Ok(PathBuf::from(value)),
    }
}

pub fn describe(root: &Path) -> Result<Location> {
    check_root(root)?;
    Ok(Location {
        directory: root.to_str().ok_or(INVALID_PATH)?.into(),
        default_directory: default_dir()?.to_string_lossy().into_owned(),
        inside_git_repo: root.ancestors().any(|path| path.join(".git").exists()),
        exists: root.is_dir(),
        cleanup_pending: false,
    })
}

fn ids(root: &Path) -> Result<Vec<String>> {
    let dir = root.join("projects");
    if !check_child(root, &dir, true)? {
        return Ok(Vec::new());
    }
    let mut result = Vec::new();
    for entry in fs::read_dir(&dir).map_err(error)? {
        let path = entry.map_err(error)?.path();
        let Some(id) = path
            .file_name()
            .and_then(|f| f.to_str())
            .and_then(|s| s.strip_suffix(".md"))
            .filter(|s| valid_id(s))
        else {
            continue;
        };
        check_child(root, &path, false)?;
        result.push(id.to_owned());
    }
    result.sort();
    Ok(result)
}

fn valid_date(s: &str) -> bool {
    if s.len() != 10 || !s.is_ascii() || &s[4..5] != "-" || &s[7..8] != "-" {
        return false;
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        s[..4].parse::<i32>(),
        s[5..7].parse::<u8>(),
        s[8..].parse::<u8>(),
    ) else {
        return false;
    };
    year > 0
        && time::Month::try_from(month)
            .is_ok_and(|month| time::Date::from_calendar_date(year, month, day).is_ok())
}

fn parse(content: &str) -> (Option<String>, Vec<Warning>) {
    // Deliberately a three-field header, never interpret YAML tags, aliases or objects.
    let mut lines = content.trim_start_matches('\u{feff}').lines().enumerate();
    let mut warnings = vec![];
    if !lines.next().is_some_and(|(_, s)| s.trim() == "---") {
        return (None, warnings);
    }
    let mut review = None;
    let mut seen = std::collections::HashSet::new();
    for (i, line) in lines {
        let line = line.trim();
        if line == "---" {
            return (review, warnings);
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut message = "memory.invalidField";
        if let Some((key, value)) = line.split_once(':') {
            let key = key.trim();
            let value = value.trim();
            let value = value
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| value.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
                .unwrap_or(value);
            if seen.insert(key) {
                match key {
                    "id" if valid_id(value) => continue,
                    "scope" if matches!(value, "personal" | "project") => continue,
                    "review_on" if valid_date(value) => {
                        review = Some(value.into());
                        continue;
                    }
                    "review_on" => message = "memory.invalidDate",
                    _ => {}
                }
            }
        }
        warnings.push(Warning {
            line: i + 1,
            message,
        });
    }
    warnings.push(Warning {
        line: 1,
        message: "memory.unclosed",
    });
    (None, warnings)
}

fn document(path: &Path) -> Result<Document> {
    if checked_metadata(path)?.is_none() {
        return Ok(Document {
            content: String::new(),
            sha256: None,
            mtime_ms: None,
            review_on: None,
            warnings: vec![],
        });
    }
    let mut input = fs::File::open(path).map_err(error)?;
    let mut content = String::new();
    input.read_to_string(&mut content).map_err(error)?;
    let mtime_ms = input
        .metadata()
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|t| t.as_millis() as u64);
    let sha256 = Some(format!("{:x}", Sha256::digest(content.as_bytes())));
    let (review_on, warnings) = parse(&content);
    Ok(Document {
        content,
        sha256,
        mtime_ms,
        review_on,
        warnings,
    })
}

pub fn read(root: &Path, project_id: Option<&str>, list: bool) -> Result<Reading> {
    let location = describe(root)?;
    let me = document(&file(root, None)?)?;
    let project = project_id
        .map(|id| document(&file(root, Some(id))?))
        .transpose()?;
    let project_ids = list.then(|| ids(root)).transpose()?;
    Ok(Reading {
        location,
        me,
        project,
        project_ids,
    })
}

fn conflict(disk: Document) -> Save {
    Save::Conflict {
        disk_content: disk.content,
        disk_hash: disk.sha256,
        disk_mtime_ms: disk.mtime_ms,
    }
}

pub fn check_expected_dir(root: &Path, expected: Option<&str>) -> Result<()> {
    if expected.is_some_and(|old| Path::new(old) != root) {
        return Err("memory.rootChanged".into());
    }
    Ok(())
}

pub fn save(root: &Path, target: Target, content: &str, expected: Option<&str>) -> Result<Save> {
    let id = match &target {
        Target::Personal(_) => None,
        Target::Project { project_id } => Some(project_id.as_str()),
    };
    let path = file(root, id)?;
    let disk = document(&path)?;
    if disk.sha256.as_deref() != expected {
        return Ok(conflict(disk));
    }
    let parent = path.parent().ok_or(INVALID_PATH)?;
    fs::create_dir_all(parent).map_err(error)?;
    file(root, id)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    temp.write_all(content.as_bytes()).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    let current = document(&file(root, id)?)?;
    if current.sha256.as_deref() != expected {
        return Ok(conflict(current));
    }
    if expected.is_none() {
        if let Err(e) = temp.persist_noclobber(&path) {
            if e.error.kind() == io::ErrorKind::AlreadyExists {
                return Ok(conflict(document(&file(root, id)?)?));
            }
            return Err(error(e));
        }
    } else {
        temp.persist(&path).map_err(error)?;
    }
    let disk = document(&file(root, id)?)?;
    if disk.content != content {
        return Ok(conflict(disk));
    }
    Ok(Save::Saved { document: disk })
}

fn inventory(root: &Path) -> Result<Vec<(PathBuf, String)>> {
    check_root(root)?;
    let mut files = vec![None];
    files.extend(ids(root)?.into_iter().map(Some));
    let mut result = vec![];
    for id in files {
        let path = file(root, id.as_deref())?;
        if let Some(hash) = document(&path)?.sha256 {
            result.push((path.strip_prefix(root).map_err(error)?.into(), hash));
        }
    }
    Ok(result)
}

// Only ME.md and projects/<id>.md are owned by Termexo. Never recursively remove a
// user-selected folder or move other files (especially .git or editor backups).
fn remove_verified(root: &Path, entries: &[(PathBuf, String)]) -> bool {
    let mut clean = true;
    for (relative, hash) in entries {
        let path = root.join(relative);
        let safe = check_root(root).is_ok()
            && (relative.parent() == Some(Path::new(""))
                || check_child(root, &root.join("projects"), true) == Ok(true))
            && check_child(root, &path, false) == Ok(true)
            && document(&path).is_ok_and(|doc| doc.sha256.as_ref() == Some(hash));
        if !safe || fs::remove_file(path).is_err() {
            clean = false;
        }
    }
    if check_root(root).is_ok() && check_child(root, &root.join("projects"), true) == Ok(true) {
        let _ = fs::remove_dir(root.join("projects"));
    }
    clean
}

pub fn change(
    db: &WorkspaceDatabase,
    new: &Path,
    mode: Mode,
    expected: Option<&str>,
) -> Result<Location> {
    let old = active(db)?;
    check_expected_dir(&old, expected)?;
    let mut info = describe(new)?;
    if old == new {
        return Ok(info);
    }
    let commit = || {
        db.write_app_setting(
            SETTING,
            if new == Path::new(&info.default_directory) {
                ""
            } else {
                &info.directory
            },
        )
        .map_err(error)
    };
    if matches!(mode, Mode::Switch) {
        commit()?;
        return Ok(info);
    }
    if old.starts_with(new)
        || new.starts_with(&old)
        || (info.exists && fs::read_dir(new).map_err(error)?.next().is_some())
    {
        return Err("memory.nonempty".into());
    }
    let entries = inventory(&old)?;
    fs::create_dir_all(new).map_err(error)?;
    check_root(new)?;
    let mut copied = vec![];
    let result = (|| {
        for (relative, hash) in &entries {
            let from = old.join(relative);
            let to = new.join(relative);
            if relative.components().count() > 1 {
                fs::create_dir_all(new.join("projects")).map_err(error)?;
                check_child(new, &new.join("projects"), true)?;
            }
            check_child(&old, &from, false)?;
            let mut temp =
                tempfile::NamedTempFile::new_in(to.parent().ok_or(INVALID_PATH)?).map_err(error)?;
            io::copy(&mut fs::File::open(from).map_err(error)?, &mut temp).map_err(error)?;
            temp.as_file().sync_all().map_err(error)?;
            if document(temp.path())?.sha256.as_ref() != Some(hash) {
                return Err("memory.rootChanged".into());
            }
            temp.persist_noclobber(&to).map_err(error)?;
            copied.push((relative.clone(), hash.clone()));
        }
        if inventory(&old)? != entries || inventory(new)? != entries {
            return Err("memory.rootChanged".into());
        }
        commit()
    })();
    if let Err(e) = result {
        remove_verified(new, &copied);
        if !info.exists {
            let _ = fs::remove_dir(new);
        }
        return Err(e);
    }
    info.exists = true;
    info.cleanup_pending = !remove_verified(&old, &entries);
    if !entries.is_empty() {
        let _ = fs::remove_dir(old);
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn me() -> Target {
        Target::Personal(Personal::Me)
    }
    fn project(id: &str) -> Target {
        Target::Project {
            project_id: id.into(),
        }
    }
    fn saved(save: Save) -> Document {
        let Save::Saved { document } = save else {
            panic!("unexpected conflict")
        };
        document
    }

    #[test]
    fn reading_empty_and_invalid_paths_is_side_effect_free() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("missing");
        let reading = read(&root, Some("abc"), true).unwrap();
        assert_eq!(reading.project_ids.unwrap(), Vec::<String>::new());
        assert_eq!(reading.me.sha256, None);
        assert_eq!(reading.project.unwrap().sha256, None);
        for id in [
            "",
            "..",
            "../ME",
            "a/b",
            r"..\foo",
            r"C:\tmp",
            "/home",
            "foo:bar",
            "NUL",
            &"x".repeat(65),
        ] {
            assert!(read(&root, Some(id), false).is_err());
            assert!(save(&root, project(id), "error", None).is_err());
        }
        assert!(!root.exists());
    }

    #[test]
    fn exact_one_project_visible_and_git_ancestors_warn() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("memory");
        fs::write(dir.path().join(".git"), "gitdir: elsewhere").unwrap();
        saved(save(&root, me(), "Hello", None).unwrap());
        saved(save(&root, project("project-a"), "confidential", None).unwrap());
        saved(save(&root, project("project-c"), "Other", None).unwrap());
        let reading = read(&root, Some("project-c"), false).unwrap();
        assert!(reading.location.inside_git_repo);
        let serialized = serde_json::to_string(&reading).unwrap();
        assert!(!serialized.contains("project-a") && !serialized.contains("confidential"));
        assert_eq!(reading.me.content, "Hello");
        assert_eq!(reading.project.unwrap().content, "Other");
        assert_eq!(
            read(&root, None, true).unwrap().project_ids.unwrap(),
            ["project-a", "project-c"]
        );
    }

    #[test]
    fn external_edit_delete_and_new_file_conflicts_preserve_the_disk() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let a = saved(save(root, me(), "before", None).unwrap());
        fs::write(root.join("ME.md"), "after").unwrap();
        let Save::Conflict {
            disk_content,
            disk_hash,
            disk_mtime_ms,
        } = save(root, me(), "mine", a.sha256.as_deref()).unwrap()
        else {
            panic!()
        };
        assert_eq!(disk_content, "after");
        assert!(disk_mtime_ms.is_some());
        assert_eq!(fs::read_to_string(root.join("ME.md")).unwrap(), "after");
        assert!(matches!(
            save(root, me(), "mine", None).unwrap(),
            Save::Conflict { .. }
        ));
        let b = saved(save(root, me(), "mine", disk_hash.as_deref()).unwrap());
        assert_eq!(b.content, "mine");
        fs::remove_file(root.join("ME.md")).unwrap();
        assert!(matches!(
            save(root, me(), "mine", b.sha256.as_deref()).unwrap(),
            Save::Conflict {
                disk_hash: None,
                ..
            }
        ));
        assert!(!root.join("ME.md").exists());
    }

    #[test]
    fn malformed_headers_are_advisory_only() {
        let dir = tempfile::tempdir().unwrap();
        let bad = "---\nreview_on: 2026-02-29\nscope: bad\nunsupported\n---\n正文";
        let doc = saved(save(dir.path(), me(), bad, None).unwrap());
        assert_eq!(doc.content, bad);
        assert_eq!(
            doc.warnings.iter().map(|w| w.line).collect::<Vec<_>>(),
            [2, 3, 4]
        );
        assert_eq!(
            parse("---\r\nreview_on: '2028-02-29'\r\n---\r\n")
                .0
                .as_deref(),
            Some("2028-02-29")
        );
        assert!(!parse("---\nreview_on: 2028-02-29").1.is_empty());
    }

    #[test]
    fn relocation_is_verified_constrained_and_reversible() {
        let dir = tempfile::tempdir().unwrap();
        let db = WorkspaceDatabase::open(dir.path().join("settings.sqlite")).unwrap();
        let old = dir.path().join("old");
        let new = dir.path().join("new");
        let taken = dir.path().join("taken");
        fs::create_dir(&taken).unwrap();
        fs::write(taken.join("original"), "Keep").unwrap();
        change(&db, &old, Mode::Switch, None).unwrap();
        assert!(!old.exists());
        saved(save(&old, me(), "old me", None).unwrap());
        fs::write(old.join("other.md"), "Not managed").unwrap();
        saved(save(&old, project("a"), "test", None).unwrap());
        assert!(change(&db, &taken, Mode::Move, None).is_err());
        assert_eq!(active(&db).unwrap(), old);
        assert!(change(&db, &old.join("child"), Mode::Move, None).is_err());
        change(&db, &new, Mode::Move, None).unwrap();
        assert_eq!(active(&db).unwrap(), new);
        assert_eq!(fs::read_to_string(new.join("ME.md")).unwrap(), "old me");
        assert_eq!(
            fs::read_to_string(new.join("projects/a.md")).unwrap(),
            "test"
        );
        assert!(!old.join("ME.md").exists());
        assert!(old.join("other.md").exists());
        assert!(change(&db, &taken, Mode::Switch, old.to_str()).is_err());
        change(&db, &taken, Mode::Switch, new.to_str()).unwrap();
        assert_eq!(active(&db).unwrap(), taken);
        assert!(new.join("ME.md").exists() && taken.join("original").exists());
    }

    #[test]
    fn rejects_linked_projects_even_when_target_exists() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let outside = dir.path().join("outside");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("a.md"), "secret").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("projects")).unwrap();
        #[cfg(windows)]
        {
            // A directory junction requires no symlink privilege on Windows.
            let result = std::process::Command::new("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(root.join("projects"))
                .arg(&outside)
                .output()
                .unwrap();
            assert!(result.status.success());
        }
        assert!(read(&root, Some("a"), false).is_err());
        assert!(save(&root, project("a"), "new", None).is_err());
        assert_eq!(fs::read_to_string(outside.join("a.md")).unwrap(), "secret");
    }
}
