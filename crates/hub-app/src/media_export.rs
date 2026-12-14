use crate::error::AppError;
use hub_contracts::ipc::ExportedMediaFileResult;
use std::path::{Component, Path, PathBuf};

pub const MAX_EXPORTED_MEDIA_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXPORTED_MEDIA_FILENAME_LEN: usize = 128;

/// Strictly validate an exported media filename:
/// - Single safe path component (no `/`, `\`, `..`, drive prefix, leading `.`, or control chars)
/// - ASCII alphanumeric / `-` / `_` / `.` stem
/// - Extension strictly whitelisted to `.mp4` or `.webm`
pub fn validate_exported_media_filename(filename: &str) -> Result<String, String> {
    if filename.is_empty() || filename.len() > MAX_EXPORTED_MEDIA_FILENAME_LEN {
        return Err("exported media filename must be 1..=128 characters".to_string());
    }
    if filename.chars().any(char::is_control) {
        return Err("exported media filename must not contain control characters".to_string());
    }
    if filename != filename.trim() {
        return Err(
            "exported media filename must not have leading or trailing whitespace".to_string(),
        );
    }
    if filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || filename.contains(':')
        || filename.starts_with('.')
    {
        return Err("exported media filename contains disallowed path characters".to_string());
    }

    let path = Path::new(filename);
    let mut components = path.components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(name)), None) if name.to_str() == Some(filename) => {}
        _ => return Err("exported media filename must be a single path segment".to_string()),
    }

    let (stem, ext) = filename.rsplit_once('.').ok_or_else(|| {
        "exported media filename must include .mp4 or .webm extension".to_string()
    })?;
    if stem.is_empty() {
        return Err("exported media filename stem must not be empty".to_string());
    }
    if !stem
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        || !stem
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
    {
        return Err("exported media filename contains unsupported characters".to_string());
    }

    let ext_lower = ext.to_ascii_lowercase();
    if ext_lower != "mp4" && ext_lower != "webm" {
        return Err(format!(
            "unsupported exported media extension '.{ext}' (allowed: .mp4, .webm)"
        ));
    }

    Ok(format!("{stem}.{ext_lower}"))
}

/// Persist validated media bytes inside `export_dir/<filename>` with size and containment checks.
pub fn save_exported_media_bytes_to_dir(
    export_dir: &Path,
    filename: &str,
    bytes: &[u8],
) -> Result<ExportedMediaFileResult, String> {
    let safe_name = validate_exported_media_filename(filename)?;
    if bytes.is_empty() {
        return Err("exported media payload must not be empty".to_string());
    }
    if bytes.len() > MAX_EXPORTED_MEDIA_BYTES {
        return Err(format!(
            "exported media payload exceeds maximum size of {} bytes",
            MAX_EXPORTED_MEDIA_BYTES
        ));
    }

    std::fs::create_dir_all(export_dir).map_err(|e| e.to_string())?;
    let canonical_dir = std::fs::canonicalize(export_dir).map_err(|e| e.to_string())?;
    let target_path = canonical_dir.join(&safe_name);
    if target_path.parent() != Some(canonical_dir.as_path()) {
        return Err("resolved exported media path escapes exports directory".to_string());
    }

    std::fs::write(&target_path, bytes).map_err(|e| e.to_string())?;
    Ok(ExportedMediaFileResult {
        path: target_path.to_string_lossy().to_string(),
        filename: safe_name,
        size_bytes: bytes.len(),
    })
}

/// Verify that `raw_path` resolves to an existing `.mp4`/`.webm` file strictly inside `export_dir`.
pub fn resolve_exported_media_path_in_dir(
    export_dir: &Path,
    raw_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("exported media path must not be empty".to_string());
    }
    let canonical_dir = std::fs::canonicalize(export_dir).map_err(|e| e.to_string())?;
    let canonical_file = std::fs::canonicalize(trimmed).map_err(|e| e.to_string())?;
    if !canonical_file.starts_with(&canonical_dir) {
        return Err("target path is outside the Pulse Hub exports directory".to_string());
    }
    if !canonical_file.is_file() {
        return Err("target path is not a regular file".to_string());
    }
    let name = canonical_file
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "target path has invalid filename".to_string())?;
    validate_exported_media_filename(name)?;
    Ok(canonical_file)
}

pub fn save_exported_media_bytes_app(
    export_dir: &Path,
    filename: &str,
    bytes: &[u8],
) -> Result<ExportedMediaFileResult, AppError> {
    save_exported_media_bytes_to_dir(export_dir, filename, bytes).map_err(AppError::InvalidInput)
}

pub fn resolve_exported_media_path_app(
    export_dir: &Path,
    raw_path: &str,
) -> Result<PathBuf, AppError> {
    resolve_exported_media_path_in_dir(export_dir, raw_path).map_err(AppError::InvalidInput)
}
