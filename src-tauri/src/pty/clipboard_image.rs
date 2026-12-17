use std::io::{self, Write};
use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine as _};

#[cfg(all(windows, feature = "desktop"))]
pub(super) mod windows;

const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

fn invalid_image(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

pub(super) fn decode_image(encoded: &str) -> io::Result<Vec<u8>> {
    if encoded.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err(invalid_image("Clipboard image exceeds 8 MiB"));
    }
    STANDARD
        .decode(encoded)
        .map_err(|_| invalid_image("Invalid clipboard image data"))
}

pub(super) fn stage_image(directory: &Path, bytes: &[u8]) -> io::Result<tempfile::TempPath> {
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(invalid_image("Clipboard image exceeds 8 MiB"));
    }
    let suffix = match bytes {
        [137, b'P', b'N', b'G', 13, 10, 26, 10, ..] => ".png",
        [255, 216, 255, ..] => ".jpg",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => ".webp",
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => ".gif",
        _ => {
            return Err(invalid_image(
                "Clipboard images must be PNG, JPEG, WebP, or GIF",
            ))
        }
    };
    let mut file = tempfile::Builder::new()
        .prefix("image-")
        .suffix(suffix)
        .tempfile_in(directory)?;
    file.write_all(bytes)?;
    Ok(file.into_temp_path())
}

pub(super) fn paste_sequence(
    path: &Path,
    shell_argument: bool,
    bracketed: bool,
) -> io::Result<String> {
    let path = path
        .to_str()
        .filter(|path| !path.chars().any(char::is_control))
        .ok_or_else(|| invalid_image("Clipboard image path cannot be pasted into a terminal"))?;
    let text = if shell_argument {
        crate::platform::shell_quote(path)
    } else {
        path.to_owned()
    };
    Ok(if bracketed {
        format!("\x1b[200~{text}\x1b[201~")
    } else {
        text
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_images_in_generated_files_with_the_detected_extension() {
        let directory = tempfile::tempdir().unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nfixture";
        let decoded = decode_image(&STANDARD.encode(bytes)).unwrap();
        let staged = stage_image(directory.path(), &decoded).unwrap();
        let path = staged.to_path_buf();
        assert_eq!(path.parent(), Some(directory.path()));
        assert_eq!(path.extension().unwrap(), "png");
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        drop(staged);
        assert!(!path.exists());
    }

    #[test]
    fn rejects_unsupported_or_oversized_data_without_leaving_a_file() {
        let directory = tempfile::tempdir().unwrap();
        assert!(stage_image(directory.path(), b"not an image").is_err());
        assert!(stage_image(directory.path(), &vec![0; MAX_IMAGE_BYTES + 1]).is_err());
        assert!(decode_image(&"A".repeat(MAX_IMAGE_BYTES.div_ceil(3) * 4 + 1)).is_err());
        assert_eq!(directory.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn inserts_an_image_path_as_one_paste_without_submitting() {
        let path = Path::new("clipboard images/image.png");
        assert_eq!(
            paste_sequence(path, false, true).unwrap(),
            "\x1b[200~clipboard images/image.png\x1b[201~"
        );
        assert_eq!(
            paste_sequence(path, true, false).unwrap(),
            "'clipboard images/image.png'"
        );
        assert!(paste_sequence(Path::new("image\n.png"), false, true).is_err());
    }
}
