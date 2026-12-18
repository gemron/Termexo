use std::path::PathBuf;

/// A file manager can offer both a file list and preview data. Only read the names.
#[crate::runtime::command]
pub async fn read_clipboard_file_paths() -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(|| {
        let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
        match clipboard.get().file_list() {
            Ok(paths) => format_paths(paths),
            Err(arboard::Error::ContentNotAvailable) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn format_paths(paths: Vec<PathBuf>) -> Result<Option<String>, String> {
    let mut text = String::new();
    for path in paths {
        let path = path
            .to_str()
            .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
            .ok_or("Clipboard path cannot be pasted into a terminal")?;
        if !text.is_empty() {
            text.push(' ');
        }
        if path.contains(char::is_whitespace) || path.contains('"') {
            text.push('"');
            text.push_str(&path.replace('"', "\\\""));
            text.push('"');
        } else {
            text.push_str(path);
        }
    }
    Ok((!text.is_empty()).then_some(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_file_order_and_groups_paths_with_spaces() {
        let paths = vec![
            PathBuf::from(r"C:\开发\说明.md"),
            PathBuf::from(r"\\server\team share\图 1.png"),
            PathBuf::from("/home/user/docs"),
        ];
        assert_eq!(
            format_paths(paths).unwrap().as_deref(),
            Some(r#"C:\开发\说明.md "\\server\team share\图 1.png" /home/user/docs"#)
        );
        assert_eq!(format_paths(Vec::new()).unwrap(), None);
    }

    #[test]
    fn rejects_control_characters_instead_of_pasting_partial_paths() {
        for path in ["bad\npath", "bad\rpath", "bad\x1b[201~path"] {
            assert!(format_paths(vec!["good".into(), path.into()]).is_err());
        }
    }
}
