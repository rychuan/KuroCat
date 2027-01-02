use crate::local::hermes_acp::{self, ImageAttachment};
use crate::local::orca_bot_chat::CliError;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

const TEMP_RETENTION: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_TEMP_FILES: usize = 64;
const MAX_TEMP_BYTES: u64 = 128 * 1024 * 1024;
static NEXT_MATERIALIZED: AtomicU64 = AtomicU64::new(1);

pub(crate) fn temp_root() -> PathBuf {
    crate::config::app_data_dir().join("chat-attachments")
}

pub(crate) fn decode_base64(text: &str) -> Result<Vec<u8>, CliError> {
    if text.is_empty() || text.len() % 4 != 0 {
        return Err(CliError::new("attachment_failed", "invalid base64 image"));
    }
    let mut output = Vec::with_capacity(text.len() / 4 * 3);
    let chunk_count = text.len() / 4;
    for (chunk_index, chunk) in text.as_bytes().chunks_exact(4).enumerate() {
        let mut values = [0u8; 4];
        let mut padding = 0;
        for (index, byte) in chunk.iter().copied().enumerate() {
            values[index] = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' if chunk_index + 1 == chunk_count && index >= 2 && (index == 3 || chunk[3] == b'=') => {
                    padding += 1;
                    0
                }
                _ => return Err(CliError::new("attachment_failed", "invalid base64 image")),
            };
        }
        if padding > 2 {
            return Err(CliError::new("attachment_failed", "invalid base64 image"));
        }
        let n = (u32::from(values[0]) << 18) | (u32::from(values[1]) << 12) | (u32::from(values[2]) << 6) | u32::from(values[3]);
        output.push((n >> 16) as u8);
        if padding < 2 {
            output.push((n >> 8) as u8);
        }
        if padding == 0 {
            output.push(n as u8);
        }
    }
    Ok(output)
}

pub(crate) fn valid_magic(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

pub(crate) fn cleanup_temp(root: &Path, now: SystemTime, protected: &[PathBuf]) {
    let mut files: Vec<(PathBuf, u64, SystemTime)> = std::fs::read_dir(root)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let path = entry.path();
            if protected.contains(&path) {
                return None;
            }
            let metadata = entry.metadata().ok()?;
            metadata.is_file().then(|| (path, metadata.len(), metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH)))
        })
        .collect();
    files.retain(|(path, _, modified)| {
        let expired = now.duration_since(*modified).unwrap_or_default() > TEMP_RETENTION;
        if expired {
            let _ = std::fs::remove_file(path);
        }
        !expired
    });
    files.sort_by_key(|(_, _, modified)| *modified);
    let mut total: u64 = files.iter().map(|(_, size, _)| *size).sum();
    let mut count = files.len();
    for (path, size, _) in files {
        if count <= MAX_TEMP_FILES && total <= MAX_TEMP_BYTES {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            count -= 1;
            total = total.saturating_sub(size);
        }
    }
}

pub(crate) fn materialize_images(images: &[ImageAttachment], root: &Path) -> Result<Vec<ImageAttachment>, CliError> {
    std::fs::create_dir_all(root).map_err(|_| CliError::new("attachment_failed", "could not create attachment directory"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700));
    }
    cleanup_temp(root, SystemTime::now(), &[]);
    let mut created = Vec::new();
    let attempt = |created: &mut Vec<PathBuf>| -> Result<Vec<ImageAttachment>, CliError> {
        let mut result = Vec::new();
        for (index, image) in images.iter().enumerate() {
            if let Some(raw) = image.path.as_deref() {
                let descriptor = hermes_acp::describe_file(raw).map_err(|_| CliError::new("attachment_failed", "image path is not readable"))?;
                if hermes_acp::image_mime_for_path(Path::new(&descriptor.path)) != Some(image.mime_type.as_str()) {
                    return Err(CliError::new("attachment_failed", "image MIME does not match its path"));
                }
                if descriptor.size > hermes_acp::MAX_IMAGE_BYTES as u64 {
                    return Err(CliError::new("attachment_failed", "image is larger than 8 MB"));
                }
                let mut resolved = image.clone();
                resolved.path = Some(descriptor.path);
                result.push(resolved);
                continue;
            }
            let bytes = decode_base64(&image.data)?;
            if bytes.len() > hermes_acp::MAX_IMAGE_BYTES || !valid_magic(&image.mime_type, &bytes) {
                return Err(CliError::new("attachment_failed", "image bytes do not match their MIME type"));
            }
            let extension = match image.mime_type.as_str() {
                "image/png" => "png",
                "image/jpeg" => "jpg",
                "image/gif" => "gif",
                "image/webp" => "webp",
                _ => return Err(CliError::new("attachment_failed", "unsupported image MIME")),
            };
            let id = NEXT_MATERIALIZED.fetch_add(1, Ordering::Relaxed);
            let path = root.join(format!("{}-{id}-{index}.{extension}", crate::mcp::now_epoch_ms()));
            let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path)
                .map_err(|_| CliError::new("attachment_failed", "could not create pasted image"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
            }
            if std::io::Write::write_all(&mut file, &bytes).is_err() {
                let _ = std::fs::remove_file(&path);
                return Err(CliError::new("attachment_failed", "could not write pasted image"));
            }
            created.push(path.clone());
            let mut resolved = image.clone();
            resolved.path = Some(path.to_string_lossy().into_owned());
            result.push(resolved);
        }
        Ok(result)
    };
    let result = attempt(&mut created);
    if result.is_err() {
        for path in created {
            let _ = std::fs::remove_file(path);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasted_images_validate_real_bytes_and_survive_cleanup_retention() {
        let root = std::env::temp_dir().join(format!("kurocat-orca-images-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let png = hermes_acp::encode_base64(b"\x89PNG\r\n\x1a\nrest");
        let images = materialize_images(&[ImageAttachment { mime_type: "image/png".into(), data: png, ..Default::default() }], &root).unwrap();
        let path = PathBuf::from(images[0].path.clone().unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"\x89PNG\r\n\x1a\nrest");
        cleanup_temp(&root, SystemTime::now(), &[path.clone()]);
        assert!(path.exists());
        cleanup_temp(&root, SystemTime::now() + TEMP_RETENTION + Duration::from_secs(1), &[]);
        assert!(!path.exists());
        let fake = ImageAttachment { mime_type: "image/png".into(), data: hermes_acp::encode_base64(b"not a png"), ..Default::default() };
        assert!(materialize_images(&[fake.clone()], &root).is_err());
        let valid = ImageAttachment { mime_type: "image/png".into(), data: hermes_acp::encode_base64(b"\x89PNG\r\n\x1a\nrest"), ..Default::default() };
        assert!(materialize_images(&[valid, fake], &root).is_err());
        assert_eq!(std::fs::read_dir(&root).map(|entries| entries.count()).unwrap_or(0), 0, "失败时没有回滚本次已落盘图片");
        assert!(decode_base64("AA=A").is_err());
        let _ = std::fs::remove_dir_all(root);
    }
}
