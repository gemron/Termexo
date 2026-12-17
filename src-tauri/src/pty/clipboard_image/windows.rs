//! Read the Windows representations directly. WebView2 can deliver an empty paste for
//! screenshots whose only public formats are device-independent bitmaps.
use std::io::{self, Cursor};

use clipboard_win::{formats, is_format_avail, raw, register_format, Clipboard};
use image::codecs::bmp::BmpDecoder;
use image::codecs::png::{PngDecoder, PngEncoder};
use image::{DynamicImage, ImageDecoder, ImageEncoder, Limits};

use super::{invalid_image, MAX_IMAGE_BYTES};

const MAX_BITMAP_BYTES: usize = 128 * 1024 * 1024;
const BMP_FILE_HEADER: usize = 14;

fn open_clipboard() -> io::Result<Clipboard> {
    retry_clipboard(|| Clipboard::new().ok())
}

fn retry_clipboard<T>(mut open: impl FnMut() -> Option<T>) -> io::Result<T> {
    // A capture program can still own the clipboard immediately after copying.
    for delay in [0, 5, 10, 20, 40] {
        if delay != 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay));
        }
        if let Some(clipboard) = open() {
            return Ok(clipboard);
        }
    }
    Err(io::Error::other("Clipboard is busy. Try pasting again."))
}

/// None means there is no image, so the usual text paste can proceed.
pub(in crate::pty) fn read_image() -> io::Result<Option<Vec<u8>>> {
    let mut clipboard = Some(open_clipboard()?);
    let formats = ["PNG", "image/png"]
        .into_iter()
        .filter_map(register_format)
        .map(|id| id.get())
        .chain([formats::CF_DIB, formats::CF_DIBV5])
        .filter(|&id| is_format_avail(id))
        .collect::<Vec<_>>();
    let mut sequence = None;
    first_image(formats, |format, bitmap| {
        let _clipboard = match clipboard.take() {
            Some(clipboard) => clipboard,
            None => open_clipboard()?,
        };
        if sequence.is_some() && sequence != raw::seq_num() {
            return Err(io::Error::other("Clipboard changed. Try pasting again."));
        }
        let bytes = copy_format(format, bitmap);
        sequence = raw::seq_num();
        bytes
    })
}

fn first_image(
    formats: impl IntoIterator<Item = u32>,
    mut copy: impl FnMut(u32, bool) -> io::Result<Vec<u8>>,
) -> io::Result<Option<Vec<u8>>> {
    let mut failure = None;
    for format in formats {
        let bitmap = matches!(format, formats::CF_DIB | formats::CF_DIBV5);
        let bytes = copy(format, bitmap);
        // Release the system clipboard before decoding, and try the next representation
        // if an advertised PNG or one of the two DIB layouts is broken.
        let decode = if bitmap { bitmap_to_png } else { validate_png };
        match bytes.and_then(decode) {
            Ok(image) => return Ok(Some(image)),
            Err(error) if error.kind() == io::ErrorKind::InvalidInput => failure = Some(error),
            Err(error) => return Err(error),
        }
    }
    failure.map_or(Ok(None), Err)
}

fn copy_format(format: u32, bitmap: bool) -> io::Result<Vec<u8>> {
    let size = raw::size(format)
        .ok_or_else(|| invalid_image("Could not read the clipboard image"))?
        .get();
    if bitmap && size > MAX_BITMAP_BYTES {
        return Err(invalid_image("Clipboard bitmap is too large"));
    }
    if !bitmap && size > MAX_IMAGE_BYTES {
        return Err(invalid_image("Clipboard image exceeds 8 MiB"));
    }
    let prefix = if bitmap { BMP_FILE_HEADER } else { 0 };
    let mut bytes = vec![0; prefix + size];
    if raw::get(format, &mut bytes[prefix..]).ok() != Some(size) {
        return Err(invalid_image("Could not read the clipboard image"));
    }
    Ok(bytes)
}

fn decode(decoder: impl ImageDecoder) -> io::Result<DynamicImage> {
    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 || decoder.total_bytes() > MAX_BITMAP_BYTES as u64 {
        return Err(invalid_image("Clipboard bitmap is too large"));
    }
    DynamicImage::from_decoder(decoder)
        .map_err(|_| invalid_image("Could not decode the clipboard image"))
}

fn validate_png(bytes: Vec<u8>) -> io::Result<Vec<u8>> {
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_BITMAP_BYTES as u64);
    let decoder = PngDecoder::with_limits(Cursor::new(&bytes), limits)
        .map_err(|_| invalid_image("Invalid clipboard PNG"))?;
    decode(decoder)?;
    Ok(bytes)
}

/// The caller reserves space for a BMP file header in front of the clipboard DIB.
fn bitmap_to_png(mut file: Vec<u8>) -> io::Result<Vec<u8>> {
    let dib = file
        .get(BMP_FILE_HEADER..)
        .filter(|dib| dib.len() >= 40)
        .ok_or_else(|| invalid_image("Incomplete clipboard bitmap"))?;
    let field = |offset| u32::from_le_bytes(dib[offset..offset + 4].try_into().unwrap());
    let header = field(0) as usize;
    let compression = field(16);
    let bits = u16::from_le_bytes([dib[14], dib[15]]);
    let colors = field(32);
    if !matches!(header, 40 | 52 | 56 | 108 | 124) || header > dib.len() {
        return Err(invalid_image("Invalid clipboard bitmap header"));
    }

    // BI_BITFIELDS stores three masks after a 40-byte header (e.g. PixPin). V4/V5
    // already contain the masks. An explicit file offset keeps the headerless BMP
    // decoder from skipping the first three pixels of those images.
    let mut pixels = header;
    if compression == 3 {
        if header == 40 {
            pixels += 12;
        } else if header >= 108 && dib[header..].starts_with(&dib[40..52]) {
            // Some producers repeat the embedded RGB masks. Never consume pixel data
            // that only happens to start with those values in a tightly packed DIB.
            let rows = (field(8) as i32).unsigned_abs() as u64;
            let stride = (u64::from(field(4)) * u64::from(bits)).div_ceil(32) * 4;
            if stride.saturating_mul(rows) <= (dib.len() - header - 12) as u64 {
                pixels += 12;
            }
        }
    }
    let palette = if colors == 0 && bits <= 8 {
        1 << bits
    } else {
        colors
    };
    let offset = pixels as u64 + u64::from(palette) * 4;
    if offset >= dib.len() as u64 {
        return Err(invalid_image("Incomplete clipboard bitmap"));
    }
    let length = file.len() as u32;
    file[..2].copy_from_slice(b"BM");
    file[2..6].copy_from_slice(&length.to_le_bytes());
    file[10..14].copy_from_slice(&(BMP_FILE_HEADER as u32 + offset as u32).to_le_bytes());
    let decoder = BmpDecoder::new(Cursor::new(file))
        .map_err(|_| invalid_image("Invalid clipboard bitmap"))?;
    let image = decode(decoder)?;
    let mut png = Vec::new();
    PngEncoder::new(&mut png)
        .write_image(
            image.as_bytes(),
            image.width(),
            image.height(),
            image.color().into(),
        )
        .map_err(|_| invalid_image("Could not convert the clipboard bitmap to PNG"))?;
    if png.len() > MAX_IMAGE_BYTES {
        return Err(invalid_image("Clipboard image exceeds 8 MiB"));
    }
    Ok(png)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bitmap(header: u32, height: i32, bits: u16, compression: u32) -> Vec<u8> {
        let mut file = vec![0; BMP_FILE_HEADER + header as usize];
        let dib = &mut file[BMP_FILE_HEADER..];
        dib[..4].copy_from_slice(&header.to_le_bytes());
        dib[4..8].copy_from_slice(&2i32.to_le_bytes());
        dib[8..12].copy_from_slice(&height.to_le_bytes());
        dib[12..14].copy_from_slice(&1u16.to_le_bytes());
        dib[14..16].copy_from_slice(&bits.to_le_bytes());
        dib[16..20].copy_from_slice(&compression.to_le_bytes());
        if compression == 3 {
            let masks = [0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0];
            if header == 40 {
                file.extend(masks);
            } else {
                dib[40..52].copy_from_slice(&masks);
            }
        }
        file
    }

    fn pixels(file: Vec<u8>) -> Vec<u8> {
        let png = bitmap_to_png(file).unwrap();
        let png = validate_png(png).unwrap();
        image::load_from_memory(&png)
            .unwrap()
            .into_rgba8()
            .into_raw()
    }

    #[test]
    fn pixpin_bitfields_dib_preserves_colors_and_bottom_up_rows() {
        let mut file = bitmap(40, 2, 32, 3);
        file.extend([255, 0, 0, 0, 255, 255, 255, 0]); // Blue, white.
        file.extend([0, 0, 255, 0, 0, 255, 0, 0]); // Red, green.
        assert_eq!(
            pixels(file),
            [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]
        );
    }

    #[test]
    fn pixpin_screenshot_with_a_declared_image_size_round_trips_through_a_staged_png() {
        let (width, height) = (854u32, 208u32);
        let mut file = bitmap(40, height as i32, 32, 3);
        let dib = &mut file[BMP_FILE_HEADER..];
        dib[4..8].copy_from_slice(&width.to_le_bytes());
        dib[20..24].copy_from_slice(&(width * height * 4).to_le_bytes());
        for y in (0..height).rev() {
            for x in 0..width {
                file.extend([43, y as u8, x as u8, 0]);
            }
        }
        assert_eq!(file.len() - BMP_FILE_HEADER, 710_580);
        let png = first_image([formats::CF_DIB], |_, _| Ok(std::mem::take(&mut file)))
            .unwrap()
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = super::super::stage_image(dir.path(), &png).unwrap();
        let image = image::load_from_memory(&std::fs::read(&path).unwrap())
            .unwrap()
            .into_rgb8();
        assert_eq!(image.dimensions(), (width, height));
        assert!(image
            .enumerate_pixels()
            .all(|(x, y, pixel)| pixel.0 == [x as u8, y as u8, 43]));
    }

    #[test]
    fn v5_bitfields_keep_the_first_pixels_with_embedded_or_repeated_masks() {
        for repeat in [false, true] {
            let mut file = bitmap(124, -1, 32, 3);
            file[BMP_FILE_HEADER + 55] = 255;
            if repeat {
                file.extend_from_within(BMP_FILE_HEADER + 40..BMP_FILE_HEADER + 52);
            }
            file.extend([3, 2, 1, 255, 6, 5, 4, 128]);
            assert_eq!(pixels(file), [1, 2, 3, 255, 4, 5, 6, 128]);
        }
    }

    #[test]
    fn accepts_top_down_padded_rgb_and_v5_unused_alpha_bytes() {
        let mut file = bitmap(40, -2, 24, 0);
        file.extend([3, 2, 1, 6, 5, 4, 0, 0, 9, 8, 7, 12, 11, 10, 0, 0]);
        assert_eq!(
            pixels(file),
            [1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255]
        );
        let mut file = bitmap(124, 1, 32, 0);
        file.extend([3, 2, 1, 0, 6, 5, 4, 0]);
        assert_eq!(pixels(file), [1, 2, 3, 255, 4, 5, 6, 255]);
    }

    #[test]
    fn rejects_corrupt_or_excessive_images_before_staging() {
        assert!(validate_png(b"\x89PNG\r\n\x1a\nbroken".to_vec()).is_err());
        assert!(bitmap_to_png(vec![0; 8]).is_err());
        let mut truncated = bitmap(40, 1, 32, 3);
        truncated.extend([0; 7]);
        assert!(bitmap_to_png(truncated).is_err());
        let mut excessive = bitmap(124, 10000, 32, 3);
        excessive[BMP_FILE_HEADER + 4..BMP_FILE_HEADER + 8]
            .copy_from_slice(&10000i32.to_le_bytes());
        excessive.extend([0; 12]);
        assert!(bitmap_to_png(excessive).is_err());
    }

    #[test]
    fn invalid_png_falls_back_to_bitmap_but_never_to_unrelated_text() {
        let png_format = 0xc001;
        let mut dib = bitmap(40, 1, 32, 3);
        dib.extend([3, 2, 1, 0, 6, 5, 4, 0]);
        let image = first_image(
            [png_format, formats::CF_DIB, formats::CF_DIBV5],
            |id, _| match id {
                formats::CF_DIB => Ok(dib.clone()),
                formats::CF_DIBV5 => panic!("already found a valid bitmap"),
                _ => Ok(b"invalid PNG".to_vec()),
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(image::load_from_memory(&image).unwrap().width(), 2);
        assert!(first_image([png_format], |_, _| Ok(vec![0])).is_err());
        assert!(first_image([], |_, _| unreachable!()).unwrap().is_none());
        assert_eq!(
            first_image([png_format, formats::CF_DIB], |id, _| {
                assert_eq!(id, png_format);
                Ok(image.clone())
            })
            .unwrap(),
            Some(image)
        );
    }

    #[test]
    fn retries_a_busy_clipboard_and_stops_if_the_owner_changes() {
        let mut attempts = 0;
        retry_clipboard(|| {
            attempts += 1;
            (attempts == 2).then_some(())
        })
        .unwrap();
        assert_eq!(attempts, 2);
        let mut reads = 0;
        let result = first_image([0xc001, formats::CF_DIB, formats::CF_DIBV5], |_, _| {
            reads += 1;
            if reads == 1 {
                return Ok(vec![0]);
            }
            Err(io::Error::other("Clipboard changed"))
        });
        assert!(result.is_err());
        assert_eq!(reads, 2);
    }
}
