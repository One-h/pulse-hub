use std::path::{Path, PathBuf};

/// Filesystem directories owned by the Pulse Hub runtime and passed into application services.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppPaths {
    pub widgets_dir: PathBuf,
    pub artifacts_dir: PathBuf,
    pub export_dir: PathBuf,
    pub acp_attachments_dir: PathBuf,
}

impl AppPaths {
    /// Construct standard subdirectories beneath a root application data directory.
    pub fn from_data_dir(data_dir: impl AsRef<Path>) -> Self {
        let root = data_dir.as_ref();
        Self {
            widgets_dir: root.join("widgets"),
            artifacts_dir: root.join("artifacts"),
            export_dir: root.join("exports"),
            acp_attachments_dir: root.join("acp-attachments"),
        }
    }
}
