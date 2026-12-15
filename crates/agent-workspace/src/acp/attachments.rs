use super::types::AcpError;
use hub_contracts::acp::{
    is_dangerous_image_type, is_safe_raster_image_mime, validate_acp_prompt_attachments,
    AcpAttachmentKind, AcpPromptAttachment, AcpPromptCapabilities, ACP_MAX_FILE_ATTACHMENT_BYTES,
    ACP_MAX_IMAGE_ATTACHMENT_BYTES, ACP_MAX_INLINE_TEXT_FILE_BYTES,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Infer a canonical MIME type from a filename extension.
pub(crate) fn infer_attachment_mime_from_name(name: &str) -> String {
    let ext = name
        .rsplit('.')
        .next()
        .filter(|e| e.len() < name.len())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" | "svgz" => "image/svg+xml",
        "html" | "htm" => "text/html",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "md" | "markdown" => "text/markdown",
        "txt" | "log" | "env" | "gitignore" => "text/plain",
        "csv" => "text/csv",
        "xml" => "application/xml",
        "yaml" | "yml" => "text/yaml",
        "toml" => "text/plain",
        "ts" | "tsx" => "text/typescript",
        "js" | "jsx" | "mjs" | "cjs" => "text/javascript",
        "css" => "text/css",
        "rs" | "py" | "go" | "java" | "kt" | "swift" | "c" | "cc" | "cpp" | "h" | "hpp" | "sh"
        | "zsh" | "bash" | "sql" => "text/plain",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
    .to_string()
}

const B64_ENCODE_TABLE: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard RFC 4648 base64 encoding without external dependencies.
pub fn encode_base64(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let (chunks, rem) = input.as_chunks::<3>();
    for chunk in chunks {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(B64_ENCODE_TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(B64_ENCODE_TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(B64_ENCODE_TABLE[((n >> 6) & 0x3F) as usize] as char);
        out.push(B64_ENCODE_TABLE[(n & 0x3F) as usize] as char);
    }
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(B64_ENCODE_TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(B64_ENCODE_TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(B64_ENCODE_TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(B64_ENCODE_TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push(B64_ENCODE_TABLE[((n >> 6) & 0x3F) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

fn decode_b64_char(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Standard RFC 4648 base64 decoding (ignores ASCII whitespace; rejects malformed payloads).
pub fn decode_base64(input: &str) -> Result<Vec<u8>, AcpError> {
    let cleaned: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if !cleaned.len().is_multiple_of(4) {
        return Err(AcpError::InvalidParams(
            "invalid base64 payload length".into(),
        ));
    }
    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    for (idx, chunk) in cleaned.as_chunks::<4>().0.iter().enumerate() {
        let is_last = (idx + 1) * 4 == cleaned.len();
        let a = decode_b64_char(chunk[0])
            .ok_or_else(|| AcpError::InvalidParams("invalid base64 character".into()))?;
        let b = decode_b64_char(chunk[1])
            .ok_or_else(|| AcpError::InvalidParams("invalid base64 character".into()))?;

        if chunk[2] == b'=' {
            if !is_last || chunk[3] != b'=' {
                return Err(AcpError::InvalidParams("invalid base64 padding".into()));
            }
            out.push((a << 2) | (b >> 4));
            continue;
        }
        let c = decode_b64_char(chunk[2])
            .ok_or_else(|| AcpError::InvalidParams("invalid base64 character".into()))?;
        if chunk[3] == b'=' {
            if !is_last {
                return Err(AcpError::InvalidParams("invalid base64 padding".into()));
            }
            out.push((a << 2) | (b >> 4));
            out.push((b << 4) | (c >> 2));
            continue;
        }
        let d = decode_b64_char(chunk[3])
            .ok_or_else(|| AcpError::InvalidParams("invalid base64 character".into()))?;
        out.push((a << 2) | (b >> 4));
        out.push((b << 4) | (c >> 2));
        out.push((c << 6) | d);
    }
    Ok(out)
}

/// Parse `agentCapabilities.promptCapabilities` from an ACP `initialize` result payload.
pub fn parse_prompt_capabilities(init_result: &Value) -> AcpPromptCapabilities {
    let caps = init_result
        .pointer("/agentCapabilities/promptCapabilities")
        .or_else(|| init_result.pointer("/promptCapabilities"));
    let Some(obj) = caps.and_then(Value::as_object) else {
        return AcpPromptCapabilities::default();
    };
    AcpPromptCapabilities {
        image: obj.get("image").and_then(Value::as_bool).unwrap_or(false),
        audio: obj.get("audio").and_then(Value::as_bool).unwrap_or(false),
        embedded_context: obj
            .get("embeddedContext")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

/// Verify magic bytes for safe raster image formats (`png`, `jpeg`, `webp`, `gif`).
/// Strictly rejects SVG, HTML, scripts, and unrecognized payloads to prevent XSS.
pub fn detect_safe_raster_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 6 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

/// Parse pixel dimensions `(width, height)` from verified PNG/GIF/JPEG/WEBP headers.
pub fn extract_raster_image_dimensions(bytes: &[u8], mime: &str) -> Option<(u32, u32)> {
    match mime {
        "image/png" => {
            if bytes.len() < 24 || &bytes[12..16] != b"IHDR" {
                return None;
            }
            let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
            let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
            (w > 0 && h > 0).then_some((w, h))
        }
        "image/gif" => {
            if bytes.len() < 10 {
                return None;
            }
            let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
            let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
            (w > 0 && h > 0).then_some((w, h))
        }
        "image/jpeg" => parse_jpeg_dimensions(bytes),
        "image/webp" => parse_webp_dimensions(bytes),
        _ => None,
    }
}

fn parse_jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let mut i = 2usize;
    while i + 3 < bytes.len() {
        while i < bytes.len() && bytes[i] != 0xFF {
            i += 1;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if i + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            break;
        }
        let is_sof = matches!(
            marker,
            0xC0 | 0xC1
                | 0xC2
                | 0xC3
                | 0xC5
                | 0xC6
                | 0xC7
                | 0xC9
                | 0xCA
                | 0xCB
                | 0xCD
                | 0xCE
                | 0xCF
        );
        if is_sof && seg_len >= 7 && i + 7 <= bytes.len() {
            let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            return (w > 0 && h > 0).then_some((w, h));
        }
        i += seg_len;
    }
    None
}

fn parse_webp_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 30 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return None;
    }
    let chunk = &bytes[12..16];
    if chunk == b"VP8X" && bytes.len() >= 30 {
        let w = (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16)) + 1;
        let h = (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16)) + 1;
        return Some((w, h));
    }
    if chunk == b"VP8 " && bytes.len() >= 30 {
        let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
        let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
        return (w > 0 && h > 0).then_some((w, h));
    }
    if chunk == b"VP8L" && bytes.len() >= 25 && bytes[20] == 0x2F {
        let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
        let w = (bits & 0x3FFF) + 1;
        let h = ((bits >> 14) & 0x3FFF) + 1;
        return Some((w, h));
    }
    None
}

fn extension_for_safe_image_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "bin",
    }
}

/// Sanitize a single path segment (session id or filename) so it can never escape a directory.
pub fn sanitize_managed_segment(raw: &str, fallback: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(raw)
        .trim();
    let mut out = String::with_capacity(base.len().min(64));
    for ch in base.chars() {
        if out.len() >= 64 {
            break;
        }
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches('.').trim_matches('_');
    if trimmed.is_empty() || trimmed.contains("..") {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Save inline/clipboard attachment bytes into `<managed_root>/<safe_session_id>/` and return
/// lightweight metadata (never embedding base64 in the persisted struct).
pub fn save_managed_attachment_bytes(
    managed_root: &Path,
    session_id: &str,
    name: &str,
    mime_type: &str,
    bytes: &[u8],
    kind_hint: Option<AcpAttachmentKind>,
) -> Result<AcpPromptAttachment, AcpError> {
    if bytes.is_empty() {
        return Err(AcpError::InvalidParams(
            "attachment payload cannot be empty".into(),
        ));
    }
    let raw_name = name.trim();
    let inferred_mime = if mime_type.trim().is_empty() {
        infer_attachment_mime_from_name(raw_name)
    } else {
        mime_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase()
    };

    let wants_image = kind_hint == Some(AcpAttachmentKind::Image)
        || (kind_hint.is_none()
            && is_safe_raster_image_mime(&inferred_mime)
            && !is_dangerous_image_type(&inferred_mime, raw_name));

    let (kind, effective_mime, width, height, default_filename) = if wants_image {
        if is_dangerous_image_type(&inferred_mime, raw_name) {
            return Err(AcpError::InvalidParams(format!(
                "unsafe image format rejected: '{raw_name}' ({inferred_mime})"
            )));
        }
        if bytes.len() as u64 > ACP_MAX_IMAGE_ATTACHMENT_BYTES {
            return Err(AcpError::InvalidParams(format!(
                "image attachment exceeds maximum size of {} bytes",
                ACP_MAX_IMAGE_ATTACHMENT_BYTES
            )));
        }
        let verified_mime = detect_safe_raster_image_mime(bytes).ok_or_else(|| {
            AcpError::InvalidParams(format!(
                "unsupported or invalid raster image content for '{raw_name}'"
            ))
        })?;
        let dims = extract_raster_image_dimensions(bytes, verified_mime);
        let ext = extension_for_safe_image_mime(verified_mime);
        (
            AcpAttachmentKind::Image,
            verified_mime.to_string(),
            dims.map(|(w, _)| w),
            dims.map(|(_, h)| h),
            format!("clipboard-image.{ext}"),
        )
    } else {
        if bytes.len() as u64 > ACP_MAX_FILE_ATTACHMENT_BYTES {
            return Err(AcpError::InvalidParams(format!(
                "file attachment exceeds maximum size of {} bytes",
                ACP_MAX_FILE_ATTACHMENT_BYTES
            )));
        }
        (
            AcpAttachmentKind::File,
            if inferred_mime.is_empty() {
                "application/octet-stream".to_string()
            } else {
                inferred_mime
            },
            None,
            None,
            "attachment.bin".to_string(),
        )
    };

    let display_name = if raw_name.is_empty() {
        default_filename
    } else {
        raw_name.to_string()
    };
    let att_id = format!("att-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let safe_session = sanitize_managed_segment(session_id, "session");
    let safe_file = sanitize_managed_segment(&display_name, "attachment");
    let session_dir = managed_root.join(&safe_session);
    std::fs::create_dir_all(&session_dir)?;

    let file_path = session_dir.join(format!("{att_id}-{safe_file}"));
    std::fs::write(&file_path, bytes)?;
    let canonical = std::fs::canonicalize(&file_path).unwrap_or(file_path);

    let att = AcpPromptAttachment {
        id: att_id,
        kind,
        name: display_name,
        mime_type: effective_mime,
        size_bytes: bytes.len() as u64,
        path: Some(canonical.to_string_lossy().to_string()),
        width,
        height,
    };
    validate_acp_prompt_attachments(std::slice::from_ref(&att))
        .map_err(|e| AcpError::InvalidParams(e.to_string()))?;
    Ok(att)
}

/// Inspect a user-selected local file path and convert it to a validated `AcpPromptAttachment`.
/// Safe raster images are copied into `<managed_root>/<safe_session_id>/` so thumbnails remain
/// strictly scoped inside the managed directory and survive external moves/deletes.
/// Ordinary files retain their canonical local path for direct workspace reference.
pub fn prepare_attachment_from_local_path(
    managed_root: &Path,
    session_id: &str,
    source_path: &Path,
) -> Result<AcpPromptAttachment, AcpError> {
    let meta = std::fs::metadata(source_path).map_err(|e| {
        AcpError::InvalidParams(format!(
            "cannot access attachment '{}': {e}",
            source_path.display()
        ))
    })?;
    if !meta.is_file() {
        return Err(AcpError::InvalidParams(format!(
            "attachment path is not a regular file: {}",
            source_path.display()
        )));
    }
    let size_bytes = meta.len();
    if size_bytes == 0 {
        return Err(AcpError::InvalidParams(format!(
            "attachment file is empty: {}",
            source_path.display()
        )));
    }

    let name = source_path
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment")
        .to_string();
    let inferred_mime = infer_attachment_mime_from_name(&name);

    if is_safe_raster_image_mime(&inferred_mime) && !is_dangerous_image_type(&inferred_mime, &name)
    {
        if size_bytes > ACP_MAX_IMAGE_ATTACHMENT_BYTES {
            return Err(AcpError::InvalidParams(format!(
                "image attachment '{name}' ({size_bytes} bytes) exceeds {} byte limit",
                ACP_MAX_IMAGE_ATTACHMENT_BYTES
            )));
        }
        let bytes = std::fs::read(source_path)?;
        if detect_safe_raster_image_mime(&bytes).is_some() {
            return save_managed_attachment_bytes(
                managed_root,
                session_id,
                &name,
                &inferred_mime,
                &bytes,
                Some(AcpAttachmentKind::Image),
            );
        }
        // Disguised non-raster file with image extension: do not classify or render as image.
        return Err(AcpError::InvalidParams(format!(
            "file '{name}' is not a valid raster image"
        )));
    }

    if size_bytes > ACP_MAX_FILE_ATTACHMENT_BYTES {
        return Err(AcpError::InvalidParams(format!(
            "file attachment '{name}' ({size_bytes} bytes) exceeds {} byte limit",
            ACP_MAX_FILE_ATTACHMENT_BYTES
        )));
    }
    let canonical =
        std::fs::canonicalize(source_path).unwrap_or_else(|_| source_path.to_path_buf());
    let att = AcpPromptAttachment {
        id: format!("att-{}", &Uuid::new_v4().simple().to_string()[..12]),
        kind: AcpAttachmentKind::File,
        name,
        mime_type: inferred_mime,
        size_bytes,
        path: Some(canonical.to_string_lossy().to_string()),
        width: None,
        height: None,
    };
    validate_acp_prompt_attachments(std::slice::from_ref(&att))
        .map_err(|e| AcpError::InvalidParams(e.to_string()))?;
    Ok(att)
}

/// Safely read an image thumbnail data URL strictly scoped inside `managed_root`.
/// Guards against path traversal, symlinks escaping `managed_root`, oversized files, and SVG/HTML XSS.
pub fn read_managed_image_preview_data_url(
    managed_root: &Path,
    target_path: &Path,
) -> Result<String, AcpError> {
    if !managed_root.exists() {
        return Err(AcpError::InvalidParams(
            "managed attachment directory does not exist".into(),
        ));
    }
    let canonical_root = std::fs::canonicalize(managed_root)?;
    let canonical_target = std::fs::canonicalize(target_path)
        .map_err(|_| AcpError::InvalidParams("attachment preview file not found".into()))?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(AcpError::InvalidParams(
            "attachment preview path escapes managed directory".into(),
        ));
    }
    let meta = std::fs::metadata(&canonical_target)?;
    if !meta.is_file() {
        return Err(AcpError::InvalidParams(
            "attachment preview target is not a file".into(),
        ));
    }
    if meta.len() == 0 || meta.len() > ACP_MAX_IMAGE_ATTACHMENT_BYTES {
        return Err(AcpError::InvalidParams(
            "attachment preview image exceeds size limit".into(),
        ));
    }
    let bytes = std::fs::read(&canonical_target)?;
    let verified_mime = detect_safe_raster_image_mime(&bytes).ok_or_else(|| {
        AcpError::InvalidParams("attachment preview only allows safe raster image formats".into())
    })?;
    Ok(format!(
        "data:{verified_mime};base64,{}",
        encode_base64(&bytes)
    ))
}

/// Remove managed attachment files belonging to a permanently deleted or reset session.
/// Strictly validates `session_id` to prevent path traversal, sibling targeting, or symlink escape.
pub fn remove_managed_session_attachments(managed_root: &Path, session_id: &str) {
    let trimmed = session_id.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains('\0')
    {
        return;
    }
    let safe_session = sanitize_managed_segment(trimmed, "");
    if safe_session.is_empty() {
        return;
    }
    let dir = managed_root.join(&safe_session);
    let Ok(meta) = std::fs::symlink_metadata(&dir) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return;
    }
    if let (Ok(canon_root), Ok(canon_dir)) = (
        std::fs::canonicalize(managed_root),
        std::fs::canonicalize(&dir),
    ) {
        if canon_dir.parent() == Some(canon_root.as_path())
            && canon_dir.starts_with(&canon_root)
            && canon_dir != canon_root
        {
            let _ = std::fs::remove_dir_all(canon_dir);
        }
    }
}

fn file_path_to_uri(path: &str) -> String {
    let p = PathBuf::from(path);
    let normalized = p.to_string_lossy().replace('\\', "/");
    let mut encoded = String::with_capacity(normalized.len() + 16);
    if normalized.starts_with('/') {
        encoded.push_str("file://");
    } else {
        encoded.push_str("file:///");
    }
    for byte in normalized.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' | b':' => {
                encoded.push(byte as char);
            }
            _ => {
                encoded.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    encoded
}

fn is_inlineable_text_mime(mime: &str, name: &str) -> bool {
    let norm = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if norm.starts_with("text/")
        || matches!(
            norm.as_str(),
            "application/json"
                | "application/xml"
                | "application/javascript"
                | "application/typescript"
                | "application/x-yaml"
                | "image/svg+xml"
        )
    {
        return true;
    }
    let ext = name
        .rsplit('.')
        .next()
        .filter(|e| e.len() < name.len())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "txt"
            | "md"
            | "markdown"
            | "log"
            | "json"
            | "yaml"
            | "yml"
            | "toml"
            | "csv"
            | "xml"
            | "svg"
            | "html"
            | "htm"
            | "css"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "ts"
            | "tsx"
            | "rs"
            | "py"
            | "go"
            | "java"
            | "kt"
            | "swift"
            | "c"
            | "cc"
            | "cpp"
            | "h"
            | "hpp"
            | "sh"
            | "zsh"
            | "bash"
            | "sql"
    )
}

#[derive(Debug, Clone, PartialEq)]
pub struct BuiltAcpPromptBlocks {
    pub blocks: Vec<Value>,
    pub degraded_images: usize,
    pub degraded_files: usize,
}

/// Convert a user prompt + validated attachment metadata into standard ACP `session/prompt`
/// content blocks according to the engine's declared `promptCapabilities`.
///
/// - When `caps.image == true`, safe raster images are sent as ACP `image` blocks (`mimeType` + base64 `data`).
/// - When `caps.image == false`, images are NEVER silently dropped: an explicit local path reference is
///   appended to the prompt text block so local agents can inspect the file directly.
/// - Small UTF-8 text/code files are inlined as ACP `resource` blocks when `caps.embedded_context == true`;
///   otherwise files are sent as ACP `resource_link` blocks (plus a local path fallback line when
///   `caps.embedded_context == false`).
pub fn build_acp_prompt_content_blocks(
    text: &str,
    attachments: &[AcpPromptAttachment],
    caps: &AcpPromptCapabilities,
) -> Result<BuiltAcpPromptBlocks, AcpError> {
    validate_acp_prompt_attachments(attachments)
        .map_err(|e| AcpError::InvalidParams(e.to_string()))?;

    let mut media_blocks: Vec<Value> = Vec::with_capacity(attachments.len());
    let mut fallback_notes: Vec<String> = Vec::new();
    let mut degraded_images = 0usize;
    let mut degraded_files = 0usize;

    for att in attachments {
        let path_str = att.path.as_deref().map(str::trim).filter(|s| !s.is_empty());

        match att.kind {
            AcpAttachmentKind::Image => {
                if caps.image {
                    let Some(path) = path_str else {
                        return Err(AcpError::InvalidParams(format!(
                            "image attachment '{}' is missing a local file path",
                            att.name
                        )));
                    };
                    let meta = std::fs::metadata(path).map_err(|e| {
                        AcpError::InvalidParams(format!(
                            "cannot read image attachment '{}': {e}",
                            att.name
                        ))
                    })?;
                    if !meta.is_file() || meta.len() == 0 {
                        return Err(AcpError::InvalidParams(format!(
                            "image attachment '{}' is missing or empty",
                            att.name
                        )));
                    }
                    if meta.len() > ACP_MAX_IMAGE_ATTACHMENT_BYTES {
                        return Err(AcpError::InvalidParams(format!(
                            "image attachment '{}' exceeds {} byte limit",
                            att.name, ACP_MAX_IMAGE_ATTACHMENT_BYTES
                        )));
                    }
                    let bytes = std::fs::read(path)?;
                    let verified_mime = detect_safe_raster_image_mime(&bytes).ok_or_else(|| {
                        AcpError::InvalidParams(format!(
                            "image attachment '{}' failed raster format verification",
                            att.name
                        ))
                    })?;
                    media_blocks.push(json!({
                        "type": "image",
                        "mimeType": verified_mime,
                        "data": encode_base64(&bytes),
                    }));
                } else {
                    degraded_images += 1;
                    if let Some(path) = path_str {
                        fallback_notes.push(format!(
                            "[Attached image: {} ({}, {} bytes) — local path: {}]",
                            att.name, att.mime_type, att.size_bytes, path
                        ));
                    } else {
                        fallback_notes.push(format!(
                            "[Attached image: {} ({}, {} bytes)]",
                            att.name, att.mime_type, att.size_bytes
                        ));
                    }
                }
            }
            AcpAttachmentKind::File => {
                let Some(path) = path_str else {
                    degraded_files += 1;
                    fallback_notes.push(format!(
                        "[Attached file: {} ({}, {} bytes)]",
                        att.name, att.mime_type, att.size_bytes
                    ));
                    continue;
                };
                let meta = std::fs::metadata(path).map_err(|e| {
                    AcpError::InvalidParams(format!(
                        "cannot read file attachment '{}': {e}",
                        att.name
                    ))
                })?;
                if !meta.is_file() {
                    return Err(AcpError::InvalidParams(format!(
                        "file attachment '{}' is not a regular file",
                        att.name
                    )));
                }
                if meta.len() > ACP_MAX_FILE_ATTACHMENT_BYTES {
                    return Err(AcpError::InvalidParams(format!(
                        "file attachment '{}' exceeds {} byte limit",
                        att.name, ACP_MAX_FILE_ATTACHMENT_BYTES
                    )));
                }
                let uri = file_path_to_uri(path);
                let try_inline = caps.embedded_context
                    && meta.len() <= ACP_MAX_INLINE_TEXT_FILE_BYTES
                    && is_inlineable_text_mime(&att.mime_type, &att.name);
                if try_inline {
                    if let Ok(bytes) = std::fs::read(path) {
                        if let Ok(utf8_text) = String::from_utf8(bytes) {
                            media_blocks.push(json!({
                                "type": "resource",
                                "resource": {
                                    "uri": uri,
                                    "mimeType": att.mime_type,
                                    "text": utf8_text,
                                }
                            }));
                            continue;
                        }
                    }
                }
                media_blocks.push(json!({
                    "type": "resource_link",
                    "uri": uri,
                    "name": att.name,
                    "mimeType": att.mime_type,
                    "size": meta.len(),
                }));
                if !caps.embedded_context {
                    degraded_files += 1;
                    fallback_notes.push(format!(
                        "[Attached file: {} ({}, {} bytes) — local path: {}]",
                        att.name,
                        att.mime_type,
                        meta.len(),
                        path
                    ));
                }
            }
        }
    }

    let trimmed = text.trim();
    let combined_text = match (trimmed.is_empty(), fallback_notes.is_empty()) {
        (true, true) => None,
        (false, true) => Some(trimmed.to_string()),
        (true, false) => Some(fallback_notes.join("\n")),
        (false, false) => Some(format!("{trimmed}\n\n{}", fallback_notes.join("\n"))),
    };

    let mut blocks = Vec::with_capacity(media_blocks.len() + usize::from(combined_text.is_some()));
    if let Some(txt) = combined_text {
        blocks.push(json!({
            "type": "text",
            "text": txt,
        }));
    }
    blocks.extend(media_blocks);

    if blocks.is_empty() {
        return Err(AcpError::InvalidParams(
            "prompt cannot be empty without attachments".into(),
        ));
    }

    Ok(BuiltAcpPromptBlocks {
        blocks,
        degraded_images,
        degraded_files,
    })
}
