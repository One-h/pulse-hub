use super::{build_artifact_live_logic_js, build_artifact_static_logic_js, ArtifactService};
use core_bus::{BusError, EventBus};
use hub_app::AppError;
use hub_contracts::artifact::{ArtifactLiveStatus, ArtifactReloadStatus, WidgetArtifactKind};
use hub_contracts::blocks::{RichBlock, RichMarkdownBlock};
use hub_contracts::events::{HubEvent, HubWidgetUpdatedPayload};
use hub_contracts::validation::contains_control_chars;
use serde_json::{json, Map, Value};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use widget_pkg::{ArtifactSourceReloadResult, WidgetPackage, MAX_PACKAGE_BYTES};

/// Maximum allowed artifact source file size (2 MB per AGENTS.md package limit).
pub const MAX_ARTIFACT_SOURCE_BYTES: usize = MAX_PACKAGE_BYTES;

const MAX_SOURCE_PATH_CHARS: usize = 1024;
const MAX_SYNC_BATCH_WIDGETS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtifactSourceFileRead {
    pub path: String,
    pub content: String,
    pub mtime_ms: i64,
    pub hash: String,
    pub size_bytes: usize,
}

/// Pure-Rust SHA-256 hex digest for deterministic file content hashing without extra dependencies.
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (slot, word) in w[..16].iter_mut().zip(chunk.as_chunks::<4>().0) {
            *slot = u32::from_be_bytes(*word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut hex = String::with_capacity(64);
    for word in h {
        use std::fmt::Write;
        let _ = write!(hex, "{word:08x}");
    }
    hex
}

pub fn is_file_backed_artifact_kind(kind: WidgetArtifactKind) -> bool {
    matches!(
        kind,
        WidgetArtifactKind::Markdown | WidgetArtifactKind::Html
    )
}

pub fn managed_extension_for_kind(kind: WidgetArtifactKind) -> Result<&'static str, BusError> {
    match kind {
        WidgetArtifactKind::Markdown => Ok("md"),
        WidgetArtifactKind::Html => Ok("html"),
        _ => Err(BusError::InvalidArtifactSource(format!(
            "kind '{}' does not support file-backed sourcePath",
            kind.as_str()
        ))),
    }
}

pub fn validate_source_extension(
    kind: WidgetArtifactKind,
    path: &Path,
) -> Result<&'static str, BusError> {
    if !is_file_backed_artifact_kind(kind) {
        return Err(BusError::InvalidArtifactSource(format!(
            "kind '{}' does not support sourcePath file loading",
            kind.as_str()
        )));
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();

    match kind {
        WidgetArtifactKind::Markdown => match ext.as_str() {
            "md" => Ok("md"),
            "markdown" => Ok("markdown"),
            "txt" => Ok("txt"),
            _ => Err(BusError::InvalidArtifactSource(format!(
                "unsupported file extension for markdown sourcePath '{}' (expected .md, .markdown, or .txt)",
                path.display()
            ))),
        },
        WidgetArtifactKind::Html => match ext.as_str() {
            "html" => Ok("html"),
            "htm" => Ok("htm"),
            _ => Err(BusError::InvalidArtifactSource(format!(
                "unsupported file extension for html sourcePath '{}' (expected .html or .htm)",
                path.display()
            ))),
        },
        _ => Err(BusError::InvalidArtifactSource(format!(
            "kind '{}' does not support sourcePath file loading",
            kind.as_str()
        ))),
    }
}

fn validate_absolute_source_path(raw_path: &str) -> Result<String, BusError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_SOURCE_PATH_CHARS
        || contains_control_chars(trimmed)
    {
        return Err(BusError::InvalidArtifactSource(
            "sourcePath must be a non-empty path <= 1024 chars with no control characters".into(),
        ));
    }
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err(BusError::InvalidArtifactSource(format!(
            "sourcePath must be an absolute local file path (got '{trimmed}')"
        )));
    }
    Ok(trimmed.to_string())
}

fn metadata_mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(EventBus::now_ms)
}

/// Validate and read a UTF-8 `.md`/`.markdown`/`.txt` or `.html`/`.htm` local file (`<= 2 MB`).
pub fn read_validated_artifact_source(
    kind: WidgetArtifactKind,
    raw_path: &str,
) -> Result<ArtifactSourceFileRead, BusError> {
    let clean_path = validate_absolute_source_path(raw_path)?;
    let path = Path::new(&clean_path);
    validate_source_extension(kind, path)?;

    let meta = std::fs::metadata(path).map_err(|err| {
        if err.kind() == ErrorKind::NotFound {
            BusError::InvalidArtifactSource(format!("source file does not exist: {clean_path}"))
        } else {
            BusError::InvalidArtifactSource(format!(
                "cannot access source file '{clean_path}': {err}"
            ))
        }
    })?;

    if meta.is_dir() {
        return Err(BusError::InvalidArtifactSource(format!(
            "sourcePath points to a directory, expected a file: {clean_path}"
        )));
    }
    if !meta.is_file() {
        return Err(BusError::InvalidArtifactSource(format!(
            "sourcePath must point to a regular file (device/pipe/socket files are not allowed): {clean_path}"
        )));
    }
    if meta.len() > MAX_ARTIFACT_SOURCE_BYTES as u64 {
        return Err(BusError::InvalidArtifactSource(format!(
            "source file exceeds 2 MB limit ({} bytes > {} bytes): {clean_path}",
            meta.len(),
            MAX_ARTIFACT_SOURCE_BYTES
        )));
    }

    let bytes = std::fs::read(path).map_err(|err| {
        BusError::InvalidArtifactSource(format!("failed to read source file '{clean_path}': {err}"))
    })?;
    if bytes.len() > MAX_ARTIFACT_SOURCE_BYTES {
        return Err(BusError::InvalidArtifactSource(format!(
            "source file exceeds 2 MB limit ({} bytes > {} bytes): {clean_path}",
            bytes.len(),
            MAX_ARTIFACT_SOURCE_BYTES
        )));
    }

    let raw_text = String::from_utf8(bytes).map_err(|_| {
        BusError::InvalidArtifactSource(format!(
            "source file is not valid UTF-8 text: {clean_path}"
        ))
    })?;
    let content = raw_text
        .strip_prefix('\u{FEFF}')
        .unwrap_or(&raw_text)
        .to_string();
    if content.trim().is_empty() {
        return Err(BusError::InvalidArtifactSource(format!(
            "source file is empty: {clean_path}"
        )));
    }

    let size_bytes = content.len();
    let mtime_ms = metadata_mtime_ms(&meta);
    let hash = sha256_hex(content.as_bytes());
    Ok(ArtifactSourceFileRead {
        path: clean_path,
        content,
        mtime_ms,
        hash,
        size_bytes,
    })
}

/// Sanitize a path segment (`canvasId` or `artifactId` slug) so managed files never escape `artifacts_dir`.
pub fn sanitize_managed_path_segment(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(72));
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if out.len() >= 72 {
            break;
        }
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch);
            prev_dash = false;
        } else if ch == '-' || ch == '.' {
            if !out.is_empty() && !prev_dash {
                out.push(ch);
                prev_dash = ch == '-';
            }
        } else if !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    let cleaned = out.trim_matches(|c| c == '-' || c == '.').to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// Persist `content` into Pulse Hub's managed artifacts directory
/// (`<artifacts_dir>/<canvasId>/<artifactSlug>.<md|html>`) and return baseline metadata.
pub fn write_managed_artifact_source(
    artifacts_dir: &Path,
    canvas_id: &str,
    artifact_slug: &str,
    kind: WidgetArtifactKind,
    content: &str,
) -> Result<ArtifactSourceFileRead, BusError> {
    let ext = managed_extension_for_kind(kind)?;
    if content.trim().is_empty() {
        return Err(BusError::InvalidArtifactSource(
            "artifact content must not be empty".into(),
        ));
    }
    if content.len() > MAX_ARTIFACT_SOURCE_BYTES {
        return Err(BusError::InvalidArtifactSource(format!(
            "artifact content exceeds 2 MB limit ({} bytes > {} bytes)",
            content.len(),
            MAX_ARTIFACT_SOURCE_BYTES
        )));
    }

    let safe_canvas = sanitize_managed_path_segment(canvas_id, "default");
    let safe_slug = sanitize_managed_path_segment(artifact_slug, "artifact");
    let target_dir = artifacts_dir.join(safe_canvas);
    std::fs::create_dir_all(&target_dir)?;

    let target_path: PathBuf = target_dir.join(format!("{safe_slug}.{ext}"));
    std::fs::write(&target_path, content.as_bytes())?;

    let mtime_ms = std::fs::metadata(&target_path)
        .map(|m| metadata_mtime_ms(&m))
        .unwrap_or_else(|_| EventBus::now_ms());
    let hash = sha256_hex(content.as_bytes());
    Ok(ArtifactSourceFileRead {
        path: target_path.to_string_lossy().to_string(),
        content: content.to_string(),
        mtime_ms,
        hash,
        size_bytes: content.len(),
    })
}

/// Extract standalone UTF-8 `.md` or `.html` content from a delivered artifact package/state.
pub fn extract_artifact_export_content(
    pkg: &WidgetPackage,
    state: Option<&Value>,
) -> Result<(String, &'static str), BusError> {
    let artifact = pkg.manifest.artifact.as_ref().ok_or_else(|| {
        BusError::InvalidArtifactSource(format!(
            "widget '{}' is not a deliverable artifact",
            pkg.manifest.id
        ))
    })?;
    match artifact.kind {
        WidgetArtifactKind::Html => {
            let html = pkg
                .effective_view_html()
                .map(str::to_string)
                .ok_or_else(|| {
                    BusError::InvalidArtifactSource(
                        "html artifact has no cached HTML content".into(),
                    )
                })?;
            Ok((html, "html"))
        }
        WidgetArtifactKind::Markdown => {
            let blocks = state
                .and_then(|s| s.get("blocks"))
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    BusError::InvalidArtifactSource(
                        "markdown artifact has no cached markdown blocks".into(),
                    )
                })?;
            let parts: Vec<String> = blocks
                .iter()
                .filter_map(
                    |blk| match serde_json::from_value::<RichBlock>(blk.clone()) {
                        Ok(RichBlock::Markdown(md)) => Some(md.content),
                        _ => None,
                    },
                )
                .collect();
            if parts.is_empty() {
                return Err(BusError::InvalidArtifactSource(
                    "markdown artifact has no cached markdown content".into(),
                ));
            }
            Ok((parts.join("\n\n"), "md"))
        }
        other => Err(BusError::InvalidArtifactSource(format!(
            "only markdown and html artifacts support standalone file export (got '{}')",
            other.as_str()
        ))),
    }
}

fn build_reloaded_markdown_state(
    existing_state: Option<Value>,
    title: &str,
    markdown: &str,
) -> Value {
    let mut state = existing_state
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if !state.contains_key("title") {
        state.insert("title".into(), json!(title));
    }
    state
        .entry("badge".to_string())
        .or_insert_with(|| json!("MD"));
    state
        .entry("badgeTone".to_string())
        .or_insert_with(|| json!("accent"));
    let blocks = vec![RichBlock::Markdown(RichMarkdownBlock {
        id: None,
        faded: None,
        content: markdown.to_string(),
    })];
    state.insert(
        "blocks".into(),
        serde_json::to_value(blocks).unwrap_or_else(|_| Value::Array(Vec::new())),
    );
    state.remove("footer");
    Value::Object(state)
}

fn build_reloaded_html_state(
    existing_state: Option<Value>,
    title: &str,
    artifact_id: &str,
    version: u32,
    source_path: &str,
) -> Value {
    let mut state = existing_state
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if !state.contains_key("title") {
        state.insert("title".into(), json!(title));
    }
    state.insert("artifactId".into(), json!(artifact_id));
    state.insert("version".into(), json!(version));
    state.insert("sourcePath".into(), json!(source_path));
    Value::Object(state)
}

impl ArtifactService {
    /// Re-read a `markdown` or `html` artifact's `sourcePath` from disk on demand.
    /// Updates SQLite snapshot, version, and baseline only when the content actually changed.
    /// When the source file is missing or invalid, preserves the cached SQLite snapshot untouched.
    pub fn reload_from_source(
        &self,
        widget_id: &str,
    ) -> Result<ArtifactSourceReloadResult, AppError> {
        let mut pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;

        let mut artifact = pkg.manifest.artifact.clone().ok_or_else(|| {
            AppError::Bus(BusError::InvalidArtifactSource(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            )))
        })?;

        if !is_file_backed_artifact_kind(artifact.kind) {
            return Err(AppError::Bus(BusError::InvalidArtifactSource(format!(
                "artifact '{widget_id}' kind '{}' does not support source file reload",
                artifact.kind.as_str()
            ))));
        }

        let Some(source_path) = artifact.source_path.clone() else {
            return Ok(ArtifactSourceReloadResult {
                widget_id: widget_id.to_string(),
                status: ArtifactReloadStatus::Invalid,
                source_path: None,
                version: artifact.version,
                mtime_ms: artifact.source_mtime_ms,
                hash: artifact.source_hash,
                error: Some("artifact has no bound sourcePath".into()),
                package: None,
                state: None,
            });
        };

        let meta = match std::fs::metadata(&source_path) {
            Ok(m) => m,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                return Ok(ArtifactSourceReloadResult {
                    widget_id: widget_id.to_string(),
                    status: ArtifactReloadStatus::Missing,
                    source_path: Some(source_path),
                    version: artifact.version,
                    mtime_ms: artifact.source_mtime_ms,
                    hash: artifact.source_hash,
                    error: Some("source file not found on disk".into()),
                    package: None,
                    state: None,
                });
            }
            Err(err) => {
                return Ok(ArtifactSourceReloadResult {
                    widget_id: widget_id.to_string(),
                    status: ArtifactReloadStatus::Invalid,
                    source_path: Some(source_path),
                    version: artifact.version,
                    mtime_ms: artifact.source_mtime_ms,
                    hash: artifact.source_hash,
                    error: Some(err.to_string()),
                    package: None,
                    state: None,
                });
            }
        };

        let _ = meta;
        let read = match read_validated_artifact_source(artifact.kind, &source_path) {
            Ok(r) => r,
            Err(err) => {
                return Ok(ArtifactSourceReloadResult {
                    widget_id: widget_id.to_string(),
                    status: ArtifactReloadStatus::Invalid,
                    source_path: Some(source_path),
                    version: artifact.version,
                    mtime_ms: artifact.source_mtime_ms,
                    hash: artifact.source_hash,
                    error: Some(err.to_string()),
                    package: None,
                    state: None,
                });
            }
        };

        let existing_state_rec = self.store.get_widget_state(widget_id)?;
        let existing_state = existing_state_rec.map(|r| r.state);

        let unchanged = match artifact.source_hash.as_deref() {
            Some(prev_hash) => prev_hash == read.hash,
            None => match extract_artifact_export_content(&pkg, existing_state.as_ref()) {
                Ok((existing_content, _)) => sha256_hex(existing_content.as_bytes()) == read.hash,
                Err(_) => false,
            },
        };

        if unchanged {
            return Ok(ArtifactSourceReloadResult {
                widget_id: widget_id.to_string(),
                status: ArtifactReloadStatus::Unchanged,
                source_path: Some(source_path),
                version: artifact.version,
                mtime_ms: Some(read.mtime_ms),
                hash: Some(read.hash),
                error: None,
                package: None,
                state: None,
            });
        }

        let next_version = artifact.version.saturating_add(1);
        artifact.version = next_version;
        artifact.source_mtime_ms = Some(read.mtime_ms);
        artifact.source_hash = Some(read.hash.clone());
        pkg.manifest.version = format!("0.{next_version}.0");
        pkg.manifest.artifact = Some(artifact.clone());

        let summary = artifact
            .live_proposal
            .as_ref()
            .and_then(|p| p.summary.as_deref());
        let next_logic_js = if artifact.live_status == ArtifactLiveStatus::Active {
            if let Some(proposal) = artifact.live_proposal.as_ref() {
                build_artifact_live_logic_js(&artifact, &pkg.manifest.name, summary, proposal)?
            } else {
                build_artifact_static_logic_js(&artifact, &pkg.manifest.name, summary)?
            }
        } else {
            build_artifact_static_logic_js(&artifact, &pkg.manifest.name, summary)?
        };
        pkg.logic_js = Some(next_logic_js);

        let next_state = match artifact.kind {
            WidgetArtifactKind::Markdown => {
                build_reloaded_markdown_state(existing_state, &pkg.manifest.name, &read.content)
            }
            WidgetArtifactKind::Html => {
                pkg.view_html = Some(read.content.clone());
                build_reloaded_html_state(
                    existing_state,
                    &pkg.manifest.name,
                    &artifact.artifact_id,
                    next_version,
                    &source_path,
                )
            }
            _ => Value::Object(Map::new()),
        };

        if let Err(err) = pkg.validate() {
            return Ok(ArtifactSourceReloadResult {
                widget_id: widget_id.to_string(),
                status: ArtifactReloadStatus::Invalid,
                source_path: Some(source_path),
                version: artifact.version.saturating_sub(1).max(1),
                mtime_ms: Some(read.mtime_ms),
                hash: Some(read.hash),
                error: Some(err.to_string()),
                package: None,
                state: None,
            });
        }

        let now_ms = EventBus::now_ms();
        self.store.upsert_widget(&pkg, now_ms)?;
        self.store
            .save_widget_state(widget_id, &next_state, now_ms)?;

        self.bus.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(widget_id.to_string()),
                artifact_id: Some(artifact.artifact_id.clone()),
                kind: Some(artifact.kind.as_str().to_string()),
                version: Some(next_version),
                source_path: Some(source_path.clone()),
                source_mtime_ms: Some(read.mtime_ms),
                source_hash: Some(read.hash.clone()),
                reloaded_from_source: Some(true),
                ..Default::default()
            }),
            "ui:artifact.reload_source",
        );

        Ok(ArtifactSourceReloadResult {
            widget_id: widget_id.to_string(),
            status: ArtifactReloadStatus::Updated,
            source_path: Some(source_path),
            version: next_version,
            mtime_ms: Some(read.mtime_ms),
            hash: Some(read.hash),
            error: None,
            package: Some(pkg),
            state: Some(next_state),
        })
    }

    /// Batch on-demand sync for visible file-backed artifact cards (e.g. on window focus).
    pub fn sync_sources(
        &self,
        widget_ids: &[String],
    ) -> Result<Vec<ArtifactSourceReloadResult>, AppError> {
        let mut results = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for wid in widget_ids.iter().take(MAX_SYNC_BATCH_WIDGETS) {
            let trimmed = wid.trim();
            if trimmed.is_empty() || !seen.insert(trimmed.to_string()) {
                continue;
            }
            match self.reload_from_source(trimmed) {
                Ok(res) => results.push(res),
                Err(AppError::Bus(
                    BusError::WidgetNotFound(_) | BusError::InvalidArtifactSource(_),
                )) => continue,
                Err(err) => return Err(err),
            }
        }
        Ok(results)
    }
}
