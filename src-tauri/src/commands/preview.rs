use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use crate::runtime::State;
use base64::{engine::general_purpose::STANDARD, Engine};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::database::WorkspaceDatabase;

#[cfg(feature = "desktop")]
mod editor;

const MAX_DIRECTORY_ENTRIES: usize = 500;
const MAX_SEARCH_ENTRIES: usize = 25_000;
const MAX_SEARCH_RESULTS: usize = 100;
const SEARCH_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(800);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    name: String,
    path: String,
    directory: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDirectory {
    path: String,
    outside_project: bool,
    entries: Vec<ProjectEntry>,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPreview {
    path: String,
    outside_project: bool,
    kind: &'static str,
    mime: &'static str,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stamp: Option<String>,
    message: Option<String>,
    used_continuation: bool,
}

fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
}

fn project_root(database: &WorkspaceDatabase, workspace_id: &str) -> Result<PathBuf, String> {
    let workspace = database
        .list()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|item| item.id == workspace_id)
        .ok_or("项目不存在。")?;
    let root = Path::new(&workspace.project_path)
        .canonicalize()
        .map_err(|_| "项目目录不存在或无法读取。")?;
    if !root.is_dir() {
        return Err("项目路径不是文件夹。".into());
    }
    Ok(root)
}

fn resolve_preview_path(
    root: &Path,
    path: &str,
    continued_path: Option<&str>,
) -> Result<(PathBuf, bool), String> {
    let exact = root.join(path).canonicalize();
    let (resolved, used_continuation) = match (exact, continued_path) {
        (Err(error), Some(continued)) if error.kind() == ErrorKind::NotFound => {
            (root.join(continued).canonicalize(), true)
        }
        (resolved, _) => (resolved, false),
    };
    let resolved = resolved.map_err(|_| "文件或目录不存在，或无法读取。")?;
    Ok((resolved, used_continuation))
}

/// The project API is also called by remote clients and MCP. Never accept a scope flag over IPC.
fn project_path(
    root: &Path,
    path: &str,
    continued_path: Option<&str>,
) -> Result<(PathBuf, bool), String> {
    let (resolved, used_continuation) = resolve_preview_path(root, path, continued_path)?;
    if !resolved.starts_with(root) {
        return Err("只读预览仅支持当前项目目录内的文件。".into());
    }
    Ok((resolved, used_continuation))
}

/// Expand a leading home component without shell evaluation, environment expansion or ~otheruser.
#[cfg(feature = "desktop")]
fn expand_local_home(path: &str) -> Result<String, String> {
    let Ok(relative) = Path::new(path).strip_prefix("~") else {
        return Ok(path.to_owned());
    };
    let home = crate::platform::home_dir().ok_or("无法定位当前用户的主目录。")?;
    Ok(display_path(&home.join(relative)))
}

/// Only explicit, absolute local paths from desktop previews may cross the project boundary.
/// Reject network and device namespaces before attempting to resolve them.
#[cfg(feature = "desktop")]
fn validate_local_path(path: &str) -> Result<(), String> {
    let local = Path::new(path).is_absolute() && !path.starts_with("//");
    #[cfg(windows)]
    let local = local
        && matches!(Path::new(path).components().next(),
            Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
        && !path[2..].contains(':');
    #[cfg(unix)]
    let local = local
        && !["/dev", "/proc", "/sys"]
            .iter()
            .any(|base| Path::new(path).starts_with(base));
    if local {
        Ok(())
    } else {
        Err("请选择本机文件或目录的完整路径。".into())
    }
}

#[cfg(feature = "desktop")]
fn local_path(
    root: &Path,
    path: &str,
    continued_path: Option<&str>,
) -> Result<(PathBuf, bool), String> {
    let path = expand_local_home(path)?;
    let continued_path = continued_path.map(expand_local_home).transpose()?;
    validate_local_path(&path)?;
    if let Some(continued) = &continued_path {
        validate_local_path(continued)?;
    }
    let (resolved, used_continuation) =
        resolve_preview_path(root, &path, continued_path.as_deref())?;
    validate_local_path(&display_path(&resolved))?;
    Ok((resolved, used_continuation))
}

#[cfg(feature = "desktop")]
#[tauri::command(async)]
pub fn read_local_preview(
    workspace_id: String,
    path: String,
    continued_path: Option<String>,
    known_stamp: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Option<ProjectPreview>, String> {
    let root = project_root(&database, &workspace_id)?;
    let (resolved, continued) = local_path(&root, &path, continued_path.as_deref())?;
    read_snapshot(&root, &resolved, continued, known_stamp.as_deref())
}

#[cfg(feature = "desktop")]
#[tauri::command(async)]
pub fn save_local_preview(
    window: tauri::Window,
    workspace_id: String,
    path: String,
    expected_revision: String,
    content: String,
    database: State<'_, WorkspaceDatabase>,
) -> Result<editor::SaveOutcome, String> {
    if window.label() != "main" {
        return Err("只能在本机桌面主窗口保存文件。".into());
    }
    let root = project_root(&database, &workspace_id)?;
    editor::save(&root, &path, &expected_revision, &content)
}

#[cfg(feature = "desktop")]
#[tauri::command(async)]
pub fn list_local_preview_directory(
    workspace_id: String,
    path: String,
    database: State<'_, WorkspaceDatabase>,
) -> Result<ProjectDirectory, String> {
    let root = project_root(&database, &workspace_id)?;
    let (directory, _) = local_path(&root, &path, None)?;
    list_resolved(&root, &directory)
}

#[crate::runtime::command(async)]
pub fn list_project_directory(
    workspace_id: String,
    path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<ProjectDirectory, String> {
    let root = project_root(&database, &workspace_id)?;
    list_directory(&root, path.as_deref().unwrap_or(""))
}

fn list_directory(root: &Path, path: &str) -> Result<ProjectDirectory, String> {
    let (directory, _) = project_path(root, path, None)?;
    list_resolved(root, &directory)
}

fn list_resolved(root: &Path, directory: &Path) -> Result<ProjectDirectory, String> {
    let iterator = std::fs::read_dir(directory).map_err(|_| "无法读取此文件夹。")?;
    let mut entries = Vec::new();
    let mut truncated = false;
    for entry in iterator {
        let entry = entry.map_err(|_| "读取目录项失败，请刷新后重试。")?;
        let metadata = entry.file_type().map_err(|_| "无法读取目录项类型。")?;
        // Do not offer junctions/symlinks as navigation shortcuts outside the project.
        if metadata.is_symlink() || (!metadata.is_file() && !metadata.is_dir()) {
            continue;
        }
        if entries.len() == MAX_DIRECTORY_ENTRIES {
            truncated = true;
            break;
        }
        entries.push(ProjectEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: display_path(&entry.path()),
            directory: metadata.is_dir(),
        });
    }
    entries.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(ProjectDirectory {
        path: display_path(directory),
        outside_project: !directory.starts_with(root),
        entries,
        truncated,
    })
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum SearchMode {
    #[default]
    Contains,
    Fuzzy,
    Word,
    Regex,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct SearchOptions {
    mode: SearchMode,
    exclude: String,
}

// A bare glob matches a name at any depth. Slashes anchor it to the project root.
fn exclusion_pattern(input: &str) -> Result<Option<Regex>, String> {
    if input.len() > 1024 {
        return Err("invalid search exclusion".into());
    }
    let mut patterns = Vec::new();
    let input = input.replace('\\', "/");
    for glob in input
        .split(',')
        .map(|s| s.trim().trim_matches('/'))
        .filter(|s| !s.is_empty())
    {
        let mut pattern = String::from(if glob.contains('/') { "^" } else { "(?:^|/)" });
        let mut chars = glob.chars().peekable();
        while let Some(ch) = chars.next() {
            match ch {
                '*' if chars.next_if_eq(&'*').is_some() => {
                    pattern.push_str(if chars.next_if_eq(&'/').is_some() {
                        "(?:.*/)?"
                    } else {
                        ".*"
                    });
                }
                '*' => pattern.push_str("[^/]*"),
                '?' => pattern.push_str("[^/]"),
                _ => pattern.push_str(&regex::escape(&ch.to_string())),
            }
        }
        pattern.push('$');
        patterns.push(pattern);
    }
    if patterns.is_empty() {
        return Ok(None);
    }
    RegexBuilder::new(&patterns.join("|"))
        .case_insensitive(true)
        .size_limit(1 << 20)
        .build()
        .map(Some)
        .map_err(|_| "invalid search exclusion".into())
}

#[crate::runtime::command(async)]
pub fn search_project_files(
    workspace_id: String,
    query: String,
    options: Option<SearchOptions>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<ProjectDirectory, String> {
    search_files(
        &project_root(&database, &workspace_id)?,
        &query,
        options.unwrap_or_default(),
    )
}

/// Path-only search. The query is never treated as an OS path. Walk breadth-first so
/// a large dependency tree cannot crowd out the project's top-level source folders.
fn search_files(
    root: &Path,
    query: &str,
    options: SearchOptions,
) -> Result<ProjectDirectory, String> {
    let query = query.trim();
    if query.is_empty() || query.len() > 512 {
        return Err("请输入有效的文件名或相对路径。".into());
    }
    let needle = query.replace('\\', "/").to_lowercase();
    let pattern = match options.mode {
        SearchMode::Regex => Some(query.to_owned()),
        SearchMode::Word => Some(format!(r"(?:^|\W){}(?:$|\W)", regex::escape(&needle))),
        _ => None,
    };
    let pattern = pattern
        .map(|p| {
            RegexBuilder::new(&p)
                .case_insensitive(true)
                .size_limit(1 << 20)
                .build()
        })
        .transpose()
        .map_err(|_| "invalid search regex")?;
    let excluded = exclusion_pattern(&options.exclude)?;
    let is_match = |text: &str| {
        if let Some(pattern) = &pattern {
            pattern.is_match(text)
        } else if matches!(options.mode, SearchMode::Fuzzy) {
            let mut chars = text.chars();
            needle.chars().all(|ch| chars.any(|next| next == ch))
        } else {
            text.contains(&needle)
        }
    };
    let start = std::time::Instant::now();
    let mut pending = std::collections::VecDeque::from([root.to_path_buf()]);
    let mut visited = 0;
    let mut matches = Vec::new();
    let mut truncated = false;
    'folders: while let Some(folder) = pending.pop_front() {
        if start.elapsed() >= SEARCH_TIMEOUT {
            truncated = true;
            break;
        }
        // Check again when dequeued. A directory may have been replaced since listing.
        if !folder
            .canonicalize()
            .is_ok_and(|path| path == folder && path.starts_with(root))
        {
            truncated = true;
            continue;
        }
        let items = match std::fs::read_dir(&folder) {
            Ok(items) => items,
            Err(_) if folder == root => return Err("无法读取此文件夹。".into()),
            Err(_) => {
                truncated = true;
                continue;
            }
        };
        for item in items {
            visited += 1;
            if visited > MAX_SEARCH_ENTRIES || start.elapsed() >= SEARCH_TIMEOUT {
                truncated = true;
                break 'folders;
            }
            let Ok(item) = item else { continue };
            let Ok(kind) = item.file_type() else { continue };
            if !kind.is_file() && !kind.is_dir() {
                continue;
            }
            let name = item.file_name().to_string_lossy().into_owned();
            if kind.is_dir()
                && matches!(
                    name.as_str(),
                    ".git"
                        | ".svn"
                        | ".hg"
                        | "node_modules"
                        | "target"
                        | "dist"
                        | ".venv"
                        | ".angular"
                        | ".next"
                        | "__pycache__"
                )
            {
                continue;
            }
            let path = item.path();
            let Ok(relative) = path.strip_prefix(root) else {
                continue;
            };
            let relative = relative.to_string_lossy().replace('\\', "/");
            if excluded
                .as_ref()
                .is_some_and(|pattern| pattern.is_match(&relative))
            {
                continue;
            }
            if kind.is_dir() {
                pending.push_back(path.clone());
            }
            // Keep original letter case for regular expressions with inline flags.
            let relative = if pattern.is_some() {
                relative
            } else {
                relative.to_lowercase()
            };
            let file = if pattern.is_some() {
                name.clone()
            } else {
                name.to_lowercase()
            };
            let name_match = is_match(&file);
            if !name_match && !is_match(&relative) {
                continue;
            }
            // Exact names, prefixes and partial names precede directory-only matches.
            let rank = (
                !name_match,
                file != needle,
                !file.starts_with(&needle),
                !file.contains(&needle),
            );
            matches.push((
                rank,
                relative,
                ProjectEntry {
                    name,
                    path: display_path(&path),
                    directory: kind.is_dir(),
                },
            ));
        }
    }
    matches.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    truncated |= matches.len() > MAX_SEARCH_RESULTS;
    Ok(ProjectDirectory {
        path: display_path(root),
        outside_project: false,
        entries: matches
            .into_iter()
            .take(MAX_SEARCH_RESULTS)
            .map(|item| item.2)
            .collect(),
        truncated,
    })
}

#[crate::runtime::command(async)]
pub fn read_project_preview(
    workspace_id: String,
    path: String,
    continued_path: Option<String>,
    known_stamp: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Option<ProjectPreview>, String> {
    let root = project_root(&database, &workspace_id)?;
    let (resolved, continued) = project_path(&root, &path, continued_path.as_deref())?;
    read_snapshot(&root, &resolved, continued, known_stamp.as_deref())
}

#[cfg(test)]
fn read_preview(
    root: &Path,
    path: &str,
    continued_path: Option<&str>,
) -> Result<ProjectPreview, String> {
    let (resolved, used_continuation) = project_path(root, path, continued_path)?;
    read_resolved(root, &resolved, used_continuation)
}

#[cfg(test)]
fn read_resolved(root: &Path, resolved: &Path, continued: bool) -> Result<ProjectPreview, String> {
    read_snapshot(root, resolved, continued, None).map(Option::unwrap)
}

// A hint for automatic reads only. Saves still compare a digest of the actual disk bytes.
fn file_stamp(file: &std::fs::File) -> Option<String> {
    let meta = file.metadata().ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(format!(
        "{}-{}-{}",
        meta.len(),
        modified.as_nanos(),
        meta.permissions().readonly()
    ))
}

fn read_snapshot(
    root: &Path,
    resolved: &Path,
    used_continuation: bool,
    known_stamp: Option<&str>,
) -> Result<Option<ProjectPreview>, String> {
    let outside_project = !resolved.starts_with(root);
    if resolved.is_dir() {
        return Ok(Some(ProjectPreview {
            path: display_path(resolved),
            outside_project,
            kind: "directory",
            mime: "",
            content: String::new(),
            revision: None,
            stamp: None,
            message: None,
            used_continuation,
        }));
    }
    if !resolved.is_file() {
        return Err("请选择一个文件。".into());
    }
    let (kind, mime) = preview_format(resolved);
    let mut preview = ProjectPreview {
        path: display_path(resolved),
        outside_project,
        kind,
        mime,
        content: String::new(),
        revision: None,
        stamp: None,
        message: None,
        used_continuation,
    };
    if kind == "unsupported" {
        preview.message = Some("此格式暂不支持内置预览，请使用外部应用打开。".into());
        return Ok(Some(preview));
    }
    let mut file = std::fs::File::open(resolved).map_err(|_| "无法读取文件。")?;
    let stamp = file_stamp(&file);
    if stamp.is_some() && stamp.as_deref() == known_stamp {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|_| "读取文件失败。")?;
    // A writer may have replaced the contents while we were reading. Never cache
    // a partial snapshot under its final timestamp.
    if stamp == file_stamp(&file) {
        preview.stamp = stamp;
    }
    if kind == "image" || kind == "pdf" {
        preview.content = STANDARD.encode(bytes);
    } else {
        let text =
            String::from_utf8(bytes).map_err(|_| "此文件不是 UTF-8 文本，请使用外部应用打开。")?;
        if text.contains('\0') {
            return Err("此文件包含二进制内容，请使用外部应用打开。".into());
        }
        #[cfg(feature = "desktop")]
        if validate_local_path(&preview.path).is_ok()
            && file.metadata().is_ok_and(|m| !m.permissions().readonly())
        {
            preview.revision = Some(editor::revision(text.as_bytes()));
        }
        preview.content = text
            .strip_prefix('\u{feff}')
            .unwrap_or(&text)
            .replace("\r\n", "\n")
            .replace('\r', "\n");
    }
    Ok(Some(preview))
}

fn preview_format(resolved: &Path) -> (&'static str, &'static str) {
    let extension = resolved
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "png" => ("image", "image/png"),
        "jpg" | "jpeg" => ("image", "image/jpeg"),
        "gif" => ("image", "image/gif"),
        "webp" => ("image", "image/webp"),
        "svg" => ("image", "image/svg+xml"),
        "bmp" => ("image", "image/bmp"),
        "ico" => ("image", "image/x-icon"),
        "avif" => ("image", "image/avif"),
        "pdf" => ("pdf", "application/pdf"),
        "md" | "markdown" | "mdx" => ("markdown", "text/markdown"),
        "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp" | "rtf"
        | "exe" | "msi" | "dll" | "zip" | "gz" | "7z" | "mp4" | "mp3" | "woff" | "ttf" => {
            ("unsupported", "application/octet-stream")
        }
        _ => ("text", "text/plain"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_skips_unchanged_data_and_explicit_reads_always_return_the_file() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let path = root.join("preview.md");
        std::fs::write(&path, "before").unwrap();
        let initial = read_resolved(root, &path, false).unwrap();
        let known = initial.stamp.as_deref();
        assert!(known.is_some());
        assert!(read_snapshot(root, &path, false, known).unwrap().is_none());
        assert_eq!(read_resolved(root, &path, false).unwrap().content, "before");
        std::fs::write(&path, "changed externally").unwrap();
        let fresh = read_snapshot(root, &path, false, known).unwrap().unwrap();
        assert_eq!(fresh.content, "changed externally");
        assert_ne!(fresh.stamp, initial.stamp);
        std::fs::remove_file(&path).unwrap();
        assert!(read_snapshot(root, &path, false, known).is_err());
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn only_desktop_previews_expand_a_leading_home_component() {
        if let Some(home) = crate::platform::home_dir() {
            assert_eq!(
                Path::new(&expand_local_home("~/.claude/CLAUDE.md").unwrap()),
                home.join(".claude").join("CLAUDE.md")
            );
        }
        for path in ["~other/CLAUDE.md", "docs/~/test.md", "$HOME/CLAUDE.md"] {
            assert_eq!(expand_local_home(path).unwrap(), path);
        }
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn desktop_preview_can_show_a_local_file_and_folder_without_expanding_the_project_api() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("workspace");
        let external = temp.path().join("用户目录").join(".claude");
        std::fs::create_dir(&workspace).unwrap();
        std::fs::create_dir_all(&external).unwrap();
        let root = workspace.canonicalize().unwrap();
        let path = external.join("CLAUDE.md");
        std::fs::write(&path, "first\r\nsecond").unwrap();
        let name = display_path(&path);
        let dir = display_path(&external);
        let (file, continued) = local_path(&root, &name, None).unwrap();
        let preview = read_resolved(&root, &file, continued).unwrap();
        assert!(preview.outside_project);
        assert_eq!(preview.kind, "markdown");
        assert_eq!(preview.content, "first\nsecond");
        let (folder, _) = local_path(&root, &dir, None).unwrap();
        assert_eq!(
            read_resolved(&root, &folder, false).unwrap().kind,
            "directory"
        );
        let listing = list_resolved(&root, &folder).unwrap();
        assert!(listing.outside_project);
        assert_eq!(listing.entries[0].path, preview.path);
        assert_eq!(std::fs::read(&path).unwrap(), b"first\r\nsecond");
        let short = display_path(&external.join("CLAU"));
        assert_eq!(
            local_path(&root, &short, Some(&name)).unwrap(),
            (file, true)
        );
        assert!(read_preview(&root, &name, None).is_err());
        assert!(read_preview(&root, &short, Some(&name)).is_err());
        assert!(list_directory(&root, &dir).is_err());
        assert!(local_path(&root, "../outside", None).is_err());
        assert!(local_path(&root, &short, Some("../outside")).is_err());
        assert!(local_path(&root, "//host/share/file", None).is_err());
        #[cfg(windows)]
        for unsafe_path in [
            r"\\host\share\a",
            r"\\.\pipe\pipe",
            r"C:\name:stream",
            r"\\?\C:\a",
        ] {
            assert!(local_path(&root, unsafe_path, None)
                .unwrap_err()
                .contains("完整路径"));
        }
        std::fs::write(&path, [1, 0, 2]).unwrap();
        assert!(read_resolved(&root, &path, false).is_err());
        let large = vec![b'a'; 1024 * 1024 + 128];
        std::fs::write(&path, &large).unwrap();
        assert_eq!(
            read_resolved(&root, &path, false).unwrap().content.len(),
            large.len()
        );
    }

    #[test]
    fn file_search_ranks_names_supports_relative_paths_and_skips_dependencies() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        for file in [
            "src/main.ts",
            "src/Main.tsx",
            "src/示例/main.ts",
            "node_modules/main.ts",
        ] {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, []).unwrap();
        }
        let search = |query| search_files(&root, query, SearchOptions::default());
        let hits = search("MAIN.ts").unwrap();
        assert_eq!(hits.entries.len(), 3);
        assert_eq!(hits.entries[2].name, "Main.tsx");
        assert_eq!(search("示例\\main").unwrap().entries.len(), 1);
        assert!(search("../").unwrap().entries.is_empty());
        assert!(search(" ").is_err());
        assert!(search("示例").unwrap().entries[0].directory);
        assert!(search("node_modules").unwrap().entries.is_empty());
    }

    #[test]
    fn search_modes_match_names_and_paths_and_prune_exclusions() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        for file in [
            "src/MainView.ts",
            "src/main.test.ts",
            "src/旧/main.ts",
            "main.ts",
        ] {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, []).unwrap();
        }
        let search = |query, mode, exclude: &str| {
            search_files(
                &root,
                query,
                SearchOptions {
                    mode,
                    exclude: exclude.into(),
                },
            )
            .map(|hits| hits.entries.into_iter().map(|e| e.name).collect::<Vec<_>>())
        };
        assert_eq!(
            search("smV", SearchMode::Fuzzy, "").unwrap(),
            ["MainView.ts"]
        );
        assert_eq!(
            search("main", SearchMode::Word, "src/旧, *.test.ts").unwrap(),
            ["main.ts"]
        );
        assert_eq!(
            search(r"^main\.ts$", SearchMode::Regex, "").unwrap().len(),
            2
        );
        assert_eq!(
            search(r"^src/.*\.ts$", SearchMode::Regex, "**/main*.ts")
                .unwrap()
                .len(),
            0
        );
        assert!(search("[", SearchMode::Regex, "").is_err());
    }

    #[test]
    fn file_search_is_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        for n in 0..=MAX_SEARCH_RESULTS {
            std::fs::write(root.join(format!("{n}.ts")), []).unwrap();
        }
        let results = search_files(&root, ".ts", SearchOptions::default()).unwrap();
        assert!(results.truncated);
        assert_eq!(results.entries.len(), MAX_SEARCH_RESULTS);
    }

    #[test]
    fn previews_are_bounded_and_cannot_escape_the_project() {
        let root = std::env::temp_dir().join(format!("termexo-preview-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        std::fs::write(root.join("代码 空格.ts"), "first\r\nsecond 中文\r\n").unwrap();
        let preview = read_preview(&root, "代码 空格.ts", None).unwrap();
        assert_eq!(preview.kind, "text");
        assert_eq!(preview.content, "first\nsecond 中文\n");
        assert!(preview.path.ends_with("代码 空格.ts"));
        assert!(!preview.used_continuation);
        let truncated = display_path(&root.join("代码"));
        let continued = display_path(&root.join("代码 空格.ts"));
        let preview = read_preview(&root, &truncated, Some(&continued)).unwrap();
        assert!(preview.used_continuation);
        assert!(preview.path.ends_with("代码 空格.ts"));
        assert!(
            !read_preview(&root, "代码 空格.ts", Some("missing"))
                .unwrap()
                .used_continuation
        );
        assert!(read_preview(&root, "missing", Some("..")).is_err());
        assert!(project_path(&root, "..", None).is_err());
        assert!(read_preview(&root, "missing", None).is_err());
        std::fs::write(root.join("binary"), [0, 1, 2]).unwrap();
        assert!(read_preview(&root, "binary", None).is_err());
        let large_text = "line\n".repeat(35_000);
        std::fs::write(root.join("large.txt"), &large_text).unwrap();
        assert_eq!(
            read_preview(&root, "large.txt", None).unwrap().content,
            large_text
        );
        std::fs::write(root.join("example.docx"), b"not a document").unwrap();
        assert_eq!(
            read_preview(&root, "example.docx", None).unwrap().kind,
            "unsupported"
        );
        std::fs::write(root.join("example.png"), [137, 80, 78, 71]).unwrap();
        assert_eq!(
            read_preview(&root, "example.png", None).unwrap().content,
            "iVBORw=="
        );
        assert_eq!(list_directory(&root, "").unwrap().entries.len(), 5);
        std::fs::create_dir(root.join("bundle")).unwrap();
        std::fs::write(root.join("bundle/install.msi"), [0, 1, 2]).unwrap();
        let installer = read_preview(&root, "bundle/install.msi", Some("bundle")).unwrap();
        assert_eq!(installer.kind, "unsupported");
        assert!(installer.path.ends_with("install.msi"));
        assert!(!installer.used_continuation);
        std::fs::remove_dir_all(root).unwrap();
    }
}
