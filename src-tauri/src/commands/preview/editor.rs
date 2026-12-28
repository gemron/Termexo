//! Local desktop only. The preview string is normalized for the browser, so
//! compare the original bytes and restore their encoding when committing edits.
use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use super::{display_path, local_path, preview_format};

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveOutcome {
    Saved { revision: String },
    Conflict,
}

pub(super) fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn disk_text(original: &str, draft: &str) -> String {
    let mut result = String::with_capacity(draft.len());
    let original = if let Some(text) = original.strip_prefix('\u{feff}') {
        result.push('\u{feff}');
        text
    } else {
        original
    };
    // Most files use one convention. In a mixed file retain each line's terminator,
    // aligning an unchanged tail when lines were inserted or removed in the middle.
    if !original.contains('\r') {
        result.push_str(draft);
        return result;
    }
    if original
        .split("\r\n")
        .all(|line| !line.contains(['\r', '\n']))
    {
        for line in draft.split_inclusive('\n') {
            if let Some(body) = line.strip_suffix('\n') {
                result.push_str(body);
                result.push_str("\r\n");
            } else {
                result.push_str(line);
            }
        }
        return result;
    }
    let mut lines = Vec::new();
    let mut remaining = original;
    while let Some(at) = remaining.find(['\r', '\n']) {
        let newline = if remaining[at..].starts_with("\r\n") {
            2
        } else {
            1
        };
        lines.push((&remaining[..at], &remaining[at..at + newline]));
        remaining = &remaining[at + newline..];
    }
    let new_lines: Vec<_> = draft.split_inclusive('\n').collect();
    let terminated = new_lines
        .iter()
        .take_while(|line| line.ends_with('\n'))
        .count();
    let common_tail = lines
        .iter()
        .rev()
        .zip(new_lines[..terminated].iter().rev())
        .take_while(|((old, _), new)| Some(*old) == new.strip_suffix('\n'))
        .count();
    for (i, line) in new_lines.into_iter().enumerate() {
        let Some(body) = line.strip_suffix('\n') else {
            result.push_str(line);
            break;
        };
        let index = if i >= terminated - common_tail {
            lines.len() - (terminated - i)
        } else {
            i
        };
        result.push_str(body);
        result.push_str(lines.get(index).unwrap_or(&lines[0]).1);
    }
    result
}

pub(super) fn save(
    root: &Path,
    path: &str,
    expected: &str,
    content: &str,
) -> Result<SaveOutcome, String> {
    // Serialize compare-and-replace for two tabs editing the same file.
    static WRITES: Mutex<()> = Mutex::new(());
    let _guard = WRITES.lock().map_err(|_| "无法取得保存锁。")?;
    let (target, _) = local_path(root, path, None)?;
    if display_path(&target) != path || !target.is_file() {
        return Err("原文件路径已变化，请重新打开文件。".into());
    }
    if !matches!(preview_format(&target).0, "text" | "markdown") || content.contains('\0') {
        return Err("只能保存 UTF-8 文本文件。".into());
    }
    let original = fs::read(&target).map_err(|e| format!("读取原文件失败：{e}"))?;
    if revision(&original) != expected {
        return Ok(SaveOutcome::Conflict);
    }
    let text = std::str::from_utf8(&original).map_err(|_| "原文件不是 UTF-8 文本。")?;
    if text.contains('\0') {
        return Err("无法编辑二进制文件。".into());
    }
    // Replacing a file only requires permission on its parent on Unix. Verify
    // that the user can actually write the file itself, without truncating it.
    let permissions = target.metadata().map_err(|e| e.to_string())?.permissions();
    if permissions.readonly() {
        return Err("文件为只读，未保存修改。".into());
    }
    fs::OpenOptions::new()
        .write(true)
        .open(&target)
        .map_err(|e| format!("无法写入此文件：{e}"))?;
    let encoded = disk_text(text, content);
    let next = revision(encoded.as_bytes());
    let parent = target.parent().ok_or("无法确定文件目录。")?;
    let mut temp = NamedTempFile::new_in(parent).map_err(|e| format!("创建临时文件失败：{e}"))?;
    temp.write_all(encoded.as_bytes())
        .map_err(|e| format!("写入临时文件失败：{e}"))?;
    #[cfg(not(windows))]
    temp.as_file()
        .set_permissions(permissions)
        .map_err(|e| e.to_string())?;
    temp.as_file()
        .sync_all()
        .map_err(|e| format!("同步临时文件失败：{e}"))?;
    // Recheck after the potentially expensive write. Never create a deleted
    // file or follow a changed symlink during conflict recovery.
    if target.canonicalize().as_ref().ok() != Some(&target)
        || fs::read(&target).as_deref().ok() != Some(original.as_slice())
    {
        return Ok(SaveOutcome::Conflict);
    }
    replace(temp, &target)?;
    Ok(SaveOutcome::Saved { revision: next })
}

#[cfg(not(windows))]
fn replace(temp: NamedTempFile, target: &Path) -> Result<(), String> {
    temp.persist(target)
        .map(|_| ())
        .map_err(|e| format!("保存文件失败：{e}"))
}

#[cfg(windows)]
fn replace(temp: NamedTempFile, target: &Path) -> Result<(), String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Storage::FileSystem::{ReplaceFileW, REPLACE_FILE_FLAGS};
    let path = temp.into_temp_path();
    // ReplaceFileW retains the destination's Windows ACL and alternate streams.
    // SAFETY: both UTF-16 arguments live for the duration of this synchronous call.
    unsafe {
        ReplaceFileW(
            &HSTRING::from(target.as_os_str()),
            &HSTRING::from(path.as_os_str()),
            PCWSTR::null(),
            REPLACE_FILE_FLAGS::default(),
            None,
            None,
        )
    }
    .map_err(|e| format!("保存文件失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::preview::{read_preview, read_resolved};

    #[test]
    fn saves_local_text_inside_and_outside_the_project_without_changing_bom_or_crlf() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        fs::create_dir(&project).unwrap();
        let root = project.canonicalize().unwrap();
        for (path, outside) in [
            (root.join("code.txt"), false),
            (temp.path().join("工作树.md"), true),
        ] {
            fs::write(&path, "\u{feff}one\r\ntwo\r\n").unwrap();
            let path = path.canonicalize().unwrap();
            let preview = read_resolved(&root, &path, false).unwrap();
            assert_eq!(preview.outside_project, outside);
            assert_eq!(preview.content, "one\ntwo\n");
            let original = preview.revision.unwrap();
            let saved = save(&root, &preview.path, &original, "one\n三\nfour\n").unwrap();
            let bytes = fs::read(&path).unwrap();
            assert_eq!(bytes, "\u{feff}one\r\n三\r\nfour\r\n".as_bytes());
            let next = revision(&bytes);
            assert_eq!(
                saved,
                SaveOutcome::Saved {
                    revision: next.clone()
                }
            );
            assert_eq!(
                save(&root, &preview.path, &original, "stale").unwrap(),
                SaveOutcome::Conflict
            );
            assert_eq!(fs::read(&path).unwrap(), bytes);
            save(&root, &preview.path, &next, "").unwrap();
            assert_eq!(fs::read(&path).unwrap(), b"\xef\xbb\xbf");
            assert_eq!(read_preview(&root, &preview.path, None).is_err(), outside);
        }
    }

    #[test]
    fn checks_disk_bytes_even_when_normalized_text_is_identical_and_never_recreates_a_deleted_file()
    {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let path = root.join("notes.md");
        fs::write(&path, "draft\n").unwrap();
        let file = read_resolved(&root, &path, false).unwrap();
        let version = file.revision.unwrap();
        fs::write(&path, "draft\r\n").unwrap();
        assert_eq!(
            save(&root, &file.path, &version, "new").unwrap(),
            SaveOutcome::Conflict
        );
        assert_eq!(fs::read(&path).unwrap(), b"draft\r\n");
        fs::remove_file(&path).unwrap();
        assert!(save(&root, &file.path, &version, "new").is_err());
        assert!(!path.exists());
    }

    #[test]
    fn rejects_relative_paths_directories_read_only_files_and_non_text() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        assert!(save(&root, "../other", "", "").is_err());
        assert!(save(&root, &display_path(&root), "", "").is_err());
        for (name, bytes) in [
            ("bad.png", "text"),
            ("binary", "\0raw"),
            ("file.pdf", "text"),
        ] {
            let target = root.join(name);
            fs::write(&target, bytes).unwrap();
            assert!(save(
                &root,
                &display_path(&target),
                &revision(bytes.as_bytes()),
                "x"
            )
            .is_err());
            assert_eq!(fs::read(&target).unwrap(), bytes.as_bytes());
        }
        let target = root.join("read-only.md");
        fs::write(&target, "protected").unwrap();
        let permissions = target.metadata().unwrap().permissions();
        let mut locked = permissions.clone();
        locked.set_readonly(true);
        fs::set_permissions(&target, locked).unwrap();
        assert!(read_resolved(&root, &target, false)
            .unwrap()
            .revision
            .is_none());
        assert!(save(&root, &display_path(&target), &revision(b"protected"), "x").is_err());
        assert_eq!(fs::read(&target).unwrap(), b"protected");
        fs::set_permissions(target, permissions).unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn saves_keep_hidden_windows_files_hidden_and_clear_the_temporary_flag() {
        use std::os::windows::fs::MetadataExt;
        use windows::core::HSTRING;
        use windows::Win32::Storage::FileSystem::{
            SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_TEMPORARY,
        };

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let path = root.join("hidden.md");
        fs::write(&path, "old").unwrap();
        // SAFETY: only the file created inside this temporary directory is modified.
        unsafe {
            SetFileAttributesW(&HSTRING::from(path.as_os_str()), FILE_ATTRIBUTE_HIDDEN).unwrap();
        }
        let file = read_preview(&root, "hidden.md", None).unwrap();
        save(&root, &file.path, &file.revision.unwrap(), "new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let flags = path.metadata().unwrap().file_attributes();
        assert_eq!(flags & FILE_ATTRIBUTE_TEMPORARY.0, 0);
        assert_ne!(flags & FILE_ATTRIBUTE_HIDDEN.0, 0);
    }

    #[test]
    fn concurrent_edits_from_one_revision_only_allow_one_writer() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let path = root.join("notes.md");
        fs::write(&path, "first").unwrap();
        let file = read_preview(&root, "notes.md", None).unwrap();
        let version = file.revision.unwrap();
        let write = |text| save(&root, &file.path, &version, text).unwrap();
        let (a, b) = std::thread::scope(|scope| {
            let a = scope.spawn(|| write("left"));
            let b = scope.spawn(|| write("right"));
            (a.join().unwrap(), b.join().unwrap())
        });
        let winner = match (a, b) {
            (SaveOutcome::Saved { .. }, SaveOutcome::Conflict) => "left",
            (SaveOutcome::Conflict, SaveOutcome::Saved { .. }) => "right",
            _ => panic!("expected one successful save and one conflict"),
        };
        assert_eq!(fs::read_to_string(path).unwrap(), winner);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn file_replaced_by_a_symlink_with_the_same_content_is_not_followed() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let path = root.join("original");
        let other = root.join("other");
        fs::write(&path, "old").unwrap();
        let file = read_preview(&root, "original", None).unwrap();
        fs::rename(&path, &other).unwrap();
        std::os::unix::fs::symlink(&other, &path).unwrap();
        assert!(save(&root, &file.path, &file.revision.unwrap(), "new").is_err());
        assert_eq!(fs::read_to_string(&other).unwrap(), "old");
        assert!(path.is_symlink());
    }

    #[test]
    fn preserves_line_endings_and_trailing_newline_choice() {
        assert_eq!(disk_text("a\r\nb", "c\n\nD"), "c\r\n\r\nD");
        assert_eq!(disk_text("\u{feff}\r\n", ""), "\u{feff}");
        assert_eq!(disk_text("a\nb", "a\nB"), "a\nB");
        assert_eq!(disk_text("a\rb\r", "a\nB\n"), "a\rB\r");
        assert_eq!(
            disk_text("a\r\nb\nc\r\n", "a\nX\nb\nc\n"),
            "a\r\nX\nb\nc\r\n"
        );
        assert_eq!(disk_text("a\r\nb\nc\r\n", "a\nc\n"), "a\r\nc\r\n");
    }
}
