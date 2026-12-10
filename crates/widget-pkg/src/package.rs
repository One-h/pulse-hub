use crate::error::WidgetPkgError;
use crate::manifest::{RendererKind, WidgetManifest};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// Maximum allowed size of a serialized/imported Widget Package (2 MB per AGENTS.md).
pub const MAX_PACKAGE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactReloadStatus {
    Updated,
    Unchanged,
    Missing,
    Invalid,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSourceReloadResult {
    pub widget_id: String,
    pub status: ArtifactReloadStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtime_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package: Option<WidgetPackage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactFileExportResult {
    pub saved: bool,
    pub cancelled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub filename: String,
    pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPackage {
    pub manifest: WidgetManifest,
    #[serde(default)]
    pub logic_js: Option<String>,
    #[serde(default)]
    pub view_js: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_html: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BusEvent {
    pub topic: String,
    pub payload: Value,
    pub ts: i64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetStateRecord {
    pub widget_id: String,
    pub state: Value,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetConfigRecord {
    pub widget_id: String,
    pub config: Value,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SandboxVerifyRequest {
    pub request_id: String,
    pub package: WidgetPackage,
    pub sample_event: BusEvent,
    #[serde(default)]
    pub sample_state: Value,
    #[serde(default)]
    pub sample_config: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SandboxContextRequest {
    pub request_id: String,
    pub widget_id: String,
    pub logic_js: String,
    #[serde(default)]
    pub state: Value,
    #[serde(default)]
    pub config: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SandboxContextResult {
    pub ok: bool,
    #[serde(default)]
    pub has_to_context: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetVerifyResult {
    pub passed: bool,
    pub valid: bool,
    pub id: String,
    pub frame_duration_ms: f64,
    pub within_frame_budget: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(default)]
    pub static_passed: bool,
    #[serde(default)]
    pub sandbox_executed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logic_duration_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_next_frame: Option<bool>,
}

impl WidgetVerifyResult {
    /// Construct a failed verification result with exact static or runtime error details.
    pub fn failure(
        id: impl Into<String>,
        static_passed: bool,
        sandbox_executed: bool,
        frame_duration_ms: f64,
        error: impl Into<String>,
    ) -> Self {
        Self {
            passed: false,
            valid: false,
            id: id.into(),
            frame_duration_ms,
            within_frame_budget: frame_duration_ms <= 8.0,
            runtime_error: Some(error.into()),
            warning: None,
            static_passed,
            sandbox_executed,
            logic_duration_ms: None,
            needs_next_frame: None,
        }
    }
}

/// Static scan for forbidden APIs in sandboxed `logic.js` / `view.js`.
pub fn scan_sandbox_code(file: &str, code: &str) -> Result<(), WidgetPkgError> {
    const FORBIDDEN_PATTERNS: &[(&str, &str)] = &[
        (
            "importScripts",
            "importScripts is forbidden in widget sandbox",
        ),
        (
            "XMLHttpRequest",
            "XMLHttpRequest is forbidden in widget sandbox",
        ),
        ("WebSocket", "WebSocket is forbidden in widget sandbox"),
        ("EventSource", "EventSource is forbidden in widget sandbox"),
        (
            "localStorage",
            "localStorage is forbidden in widget sandbox",
        ),
        (
            "sessionStorage",
            "sessionStorage is forbidden in widget sandbox",
        ),
        ("indexedDB", "indexedDB is forbidden in widget sandbox"),
        (
            "__TAURI__",
            "direct Tauri IPC access is forbidden in widget sandbox",
        ),
        ("eval(", "eval() is forbidden in widget sandbox"),
    ];

    for (needle, reason) in FORBIDDEN_PATTERNS {
        if code.contains(needle) {
            return Err(WidgetPkgError::UnsafeCode {
                file: file.to_string(),
                reason: (*reason).to_string(),
            });
        }
    }
    Ok(())
}

impl WidgetPackage {
    /// Resolve the active HTML document for `html-sandbox` widgets (`view.html` preferred,
    /// falling back to `view_js` when supplied as an inline single-file HTML payload).
    pub fn effective_view_html(&self) -> Option<&str> {
        if let Some(html) = self.view_html.as_deref().filter(|s| !s.trim().is_empty()) {
            return Some(html);
        }
        if self.manifest.renderer == RendererKind::HtmlSandbox && !self.view_js.trim().is_empty() {
            return Some(self.view_js.as_str());
        }
        None
    }

    pub fn validate(&self) -> Result<(), WidgetPkgError> {
        self.manifest.validate()?;

        let approx_size = serde_json::to_vec(&self.manifest)?.len()
            + self.logic_js.as_ref().map_or(0, String::len)
            + self.view_js.len()
            + self.view_html.as_ref().map_or(0, String::len);
        if approx_size > MAX_PACKAGE_BYTES {
            return Err(WidgetPkgError::PackageTooLarge(approx_size));
        }

        if let Some(logic) = &self.logic_js {
            scan_sandbox_code("logic.js", logic)?;
        }

        match self.manifest.renderer {
            RendererKind::HtmlSandbox => {
                let html = self.effective_view_html().ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(
                        "html-sandbox widget requires non-empty view.html (viewHtml) or viewJs"
                            .into(),
                    )
                })?;
                scan_sandbox_code("view.html", html)?;
                if self
                    .view_html
                    .as_deref()
                    .is_some_and(|s| !s.trim().is_empty())
                    && !self.view_js.trim().is_empty()
                {
                    scan_sandbox_code("view.js", &self.view_js)?;
                }
            }
            RendererKind::Schema | RendererKind::Svg | RendererKind::CanvasWorker => {
                if self.view_js.trim().is_empty() {
                    return Err(WidgetPkgError::InvalidManifest(
                        "widget requires non-empty view.js".into(),
                    ));
                }
                scan_sandbox_code("view.js", &self.view_js)?;
            }
        }
        Ok(())
    }

    /// Export this widget package into a shareable `.pulsewidget` ZIP byte buffer.
    pub fn export_zip_bytes(&self) -> Result<Vec<u8>, WidgetPkgError> {
        self.validate()?;
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

            let manifest_json = serde_json::to_string_pretty(&self.manifest)?;
            zip.start_file("manifest.json", options)
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            zip.write_all(manifest_json.as_bytes())
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;

            if let Some(logic) = &self.logic_js {
                zip.start_file("logic.js", options)
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
                zip.write_all(logic.as_bytes())
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            }

            if let Some(html) = &self.view_html {
                zip.start_file("view.html", options)
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
                zip.write_all(html.as_bytes())
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            }

            if !self.view_js.is_empty() {
                zip.start_file("view.js", options)
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
                zip.write_all(self.view_js.as_bytes())
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            }

            zip.finish()
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
        }

        let bytes = buf.into_inner();
        if bytes.len() > MAX_PACKAGE_BYTES {
            return Err(WidgetPkgError::PackageTooLarge(bytes.len()));
        }
        Ok(bytes)
    }

    /// Import and strictly validate a `.pulsewidget` ZIP byte buffer.
    pub fn import_zip_bytes(bytes: &[u8]) -> Result<Self, WidgetPkgError> {
        if bytes.len() > MAX_PACKAGE_BYTES {
            return Err(WidgetPkgError::PackageTooLarge(bytes.len()));
        }
        let cursor = Cursor::new(bytes);
        let mut archive =
            ZipArchive::new(cursor).map_err(|e| WidgetPkgError::Archive(e.to_string()))?;

        let mut manifest_str: Option<String> = None;
        let mut logic_js: Option<String> = None;
        let mut view_js: Option<String> = None;
        let mut view_html: Option<String> = None;
        let mut total_uncompressed: usize = 0;

        for idx in 0..archive.len() {
            let mut file = archive
                .by_index(idx)
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            let name = file.name().to_string();
            let mut content = String::new();
            file.read_to_string(&mut content)
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            total_uncompressed = total_uncompressed.saturating_add(content.len());
            if total_uncompressed > MAX_PACKAGE_BYTES {
                return Err(WidgetPkgError::PackageTooLarge(total_uncompressed));
            }
            match name.as_str() {
                "manifest.json" => manifest_str = Some(content),
                "logic.js" => logic_js = Some(content),
                "view.js" => view_js = Some(content),
                "view.html" => view_html = Some(content),
                _ => {}
            }
        }

        let manifest_raw = manifest_str
            .ok_or_else(|| WidgetPkgError::InvalidManifest("missing manifest.json".into()))?;
        let manifest: WidgetManifest = serde_json::from_str(&manifest_raw)?;
        let view = match manifest.renderer {
            RendererKind::HtmlSandbox => {
                if view_html.is_none() && view_js.is_none() {
                    return Err(WidgetPkgError::InvalidManifest(
                        "missing view.html or view.js".into(),
                    ));
                }
                view_js.unwrap_or_default()
            }
            RendererKind::Schema | RendererKind::Svg | RendererKind::CanvasWorker => {
                view_js.ok_or_else(|| WidgetPkgError::InvalidManifest("missing view.js".into()))?
            }
        };

        let pkg = Self {
            manifest,
            logic_js,
            view_js: view,
            view_html,
        };
        pkg.validate()?;
        Ok(pkg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::{WidgetPermissions, WidgetSize};
    use serde_json::json;
    use std::collections::HashSet;

    fn sample_manifest() -> WidgetManifest {
        WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.sample".into(),
            name: "Sample".into(),
            version: "0.1.0".into(),
            author: "agent:test".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["system.pulse".into()],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        }
    }

    #[test]
    fn detects_forbidden_sandbox_apis() {
        let pkg = WidgetPackage {
            manifest: sample_manifest(),
            logic_js: Some("export function onEvent() { return eval('1+1'); }".into()),
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        assert!(matches!(
            pkg.validate(),
            Err(WidgetPkgError::UnsafeCode { .. })
        ));
    }

    #[test]
    fn exports_and_reimports_pulsewidget_zip() {
        let pkg = WidgetPackage {
            manifest: sample_manifest(),
            logic_js: Some(
                "export function onEvent(e, s) { return { ...s, v: e.payload }; }".into(),
            ),
            view_js: "export function render(ctx, s) { return false; }".into(),
            view_html: None,
        };
        let bytes = pkg.export_zip_bytes().expect("zip export");
        let restored = WidgetPackage::import_zip_bytes(&bytes).expect("zip import");
        assert_eq!(pkg, restored);
    }

    #[test]
    fn validates_and_roundtrips_all_bundled_widgets() {
        let widgets_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../widgets");
        let entries: Vec<_> = std::fs::read_dir(&widgets_dir)
            .expect("read widgets dir")
            .filter_map(Result::ok)
            .filter(|e| e.path().is_dir())
            .collect();

        assert!(
            entries.len() >= 6,
            "expected at least 6 built-in example widgets, found {}",
            entries.len()
        );

        let mut widget_ids = HashSet::new();
        let mut renderers = HashSet::new();
        let mut source_types = HashSet::new();

        for entry in entries {
            let dir = entry.path();
            let manifest_raw = std::fs::read_to_string(dir.join("manifest.json"))
                .expect("read widget manifest.json");
            let manifest: WidgetManifest =
                serde_json::from_str(&manifest_raw).expect("parse widget manifest.json");
            let logic_path = dir.join("logic.js");
            let logic_js = if logic_path.exists() {
                Some(std::fs::read_to_string(logic_path).expect("read logic.js"))
            } else {
                None
            };
            let view_js_path = dir.join("view.js");
            let view_js = if view_js_path.exists() {
                std::fs::read_to_string(view_js_path).expect("read widget view.js")
            } else {
                String::new()
            };
            let view_html_path = dir.join("view.html");
            let view_html = if view_html_path.exists() {
                Some(std::fs::read_to_string(view_html_path).expect("read widget view.html"))
            } else {
                None
            };

            let pkg = WidgetPackage {
                manifest,
                logic_js,
                view_js,
                view_html,
            };
            pkg.validate()
                .unwrap_or_else(|e| panic!("widget {} failed validation: {e}", pkg.manifest.id));

            let zip_bytes = pkg.export_zip_bytes().expect("export .pulsewidget");
            let restored = WidgetPackage::import_zip_bytes(&zip_bytes).expect("reimport zip");
            assert_eq!(pkg, restored);

            widget_ids.insert(pkg.manifest.id.clone());
            renderers.insert(format!("{:?}", pkg.manifest.renderer));
            for src in &pkg.manifest.sources {
                source_types.insert(src.source_type.clone());
            }
        }

        for expected_id in [
            "com.pulsehub.pulse-radar",
            "com.pulsehub.service-metrics",
            "com.pulsehub.git-status",
            "com.pulsehub.agent-radar",
            "com.pulsehub.agent-ops",
            "com.pulsehub.quick-scratchpad",
            "com.pulsehub.mini-kanban",
            "com.pulsehub.dev-ports",
            "com.pulsehub.github-dev-watcher",
            "com.pulsehub.gh-actions",
            "com.pulsehub.docker-monitor",
            "com.pulsehub.git-worktrees",
            "com.pulsehub.endpoint-uptime",
            "com.pulsehub.disk-power",
            "com.pulsehub.action-deck",
            "com.pulsehub.world-clock",
            "com.pulsehub.tech-feed",
        ] {
            assert!(
                widget_ids.contains(expected_id),
                "expected bundled showcase widget '{expected_id}' to exist"
            );
        }
        assert!(renderers.contains("CanvasWorker"));
        assert!(renderers.contains("Svg"));
        assert!(renderers.contains("Schema"));
        assert!(renderers.contains("HtmlSandbox"));
        assert!(source_types.contains("system_metrics"));
        assert!(source_types.contains("local_command"));
        assert!(source_types.contains("http_poll"));
        assert!(source_types.contains("agent_monitor"));
        assert!(source_types.contains("hub_analytics"));
    }

    #[test]
    fn validates_roundtrips_and_enforces_guardrails_on_html_sandbox_packages() {
        let mut m = sample_manifest();
        m.id = "com.pulsehub.html-demo".into();
        m.renderer = RendererKind::HtmlSandbox;

        let empty = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: String::new(),
            view_html: None,
        };
        assert!(matches!(
            empty.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let unsafe_html = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: String::new(),
            view_html: Some("<div>hi</div><script>window.__TAURI__.invoke('x')</script>".into()),
        };
        assert!(matches!(
            unsafe_html.validate(),
            Err(WidgetPkgError::UnsafeCode { .. })
        ));

        let oversized = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: String::new(),
            view_html: Some("a".repeat(MAX_PACKAGE_BYTES + 1)),
        };
        assert!(matches!(
            oversized.validate(),
            Err(WidgetPkgError::PackageTooLarge(_))
        ));

        let valid_html = WidgetPackage {
            manifest: m.clone(),
            logic_js: Some("export function onEvent(e, s) { return { ...s, ts: e.ts }; }".into()),
            view_js: String::new(),
            view_html: Some(
                "<!doctype html><html><body><button onclick=\"window.pulseHub.triggerAction('ping')\">Go</button></body></html>".into(),
            ),
        };
        assert_eq!(
            valid_html.effective_view_html(),
            valid_html.view_html.as_deref()
        );
        let zip_bytes = valid_html
            .export_zip_bytes()
            .expect("export html-sandbox zip");
        let restored = WidgetPackage::import_zip_bytes(&zip_bytes).expect("import html-sandbox");
        assert_eq!(valid_html, restored);

        let via_view_js = WidgetPackage {
            manifest: m,
            logic_js: None,
            view_js: "<div>Inline HTML via viewJs</div>".into(),
            view_html: None,
        };
        assert_eq!(
            via_view_js.effective_view_html(),
            Some("<div>Inline HTML via viewJs</div>")
        );
        let js_zip = via_view_js
            .export_zip_bytes()
            .expect("export viewJs html-sandbox");
        let js_restored = WidgetPackage::import_zip_bytes(&js_zip).expect("import viewJs html");
        assert_eq!(via_view_js, js_restored);
    }
}
