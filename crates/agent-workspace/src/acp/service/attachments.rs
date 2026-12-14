use super::{AcpSessionError, AcpSessionService};
use crate::acp::{
    decode_base64, detect_available_agents, prepare_attachment_from_local_path,
    read_managed_image_preview_data_url, save_managed_attachment_bytes,
};
use core_bus::normalize_engine_id;
use hub_contracts::acp::{
    AcpAttachmentKind, AcpPromptAttachment, ACP_MAX_ATTACHMENTS_PER_PROMPT,
    ACP_MAX_FILE_ATTACHMENT_BYTES,
};
use std::path::{Path, PathBuf};

fn is_non_project_gui_cwd(dir: &Path, exe_dir: Option<&Path>) -> bool {
    if dir.parent().is_none() {
        return true;
    }
    if exe_dir.is_some_and(|exe| exe == dir) {
        return true;
    }
    let raw = dir.to_string_lossy();
    let trimmed = raw.trim_end_matches(['/', '\\']);
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .is_some_and(|n| n.eq_ignore_ascii_case("system32"))
}

pub fn resolve_acp_cwd(
    requested: Option<String>,
    current_dir: Option<PathBuf>,
    exe_dir: Option<PathBuf>,
    home_dir: Option<PathBuf>,
) -> String {
    if let Some(explicit) = requested.filter(|s| !s.trim().is_empty()) {
        return explicit;
    }
    if let Some(cwd) = current_dir.as_ref() {
        if !is_non_project_gui_cwd(cwd, exe_dir.as_deref()) {
            return cwd.to_string_lossy().to_string();
        }
    }
    home_dir
        .or(current_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .to_string_lossy()
        .to_string()
}

pub fn default_acp_cwd() -> String {
    let current_dir = std::env::current_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    let home_dir = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    resolve_acp_cwd(None, current_dir, exe_dir, home_dir)
}

impl AcpSessionService {
    pub fn resolve_spawn_engine(requested: Option<&str>) -> Result<String, AcpSessionError> {
        match requested.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw_engine) => normalize_engine_id(raw_engine)
                .map(ToString::to_string)
                .ok_or_else(|| {
                    AcpSessionError::InvalidParams(format!("unknown ACP engine '{raw_engine}'"))
                }),
            None => Ok(detect_available_agents()
                .into_iter()
                .find(|a| a.installed)
                .map(|a| a.id)
                .unwrap_or_else(|| "claude".to_string())),
        }
    }

    fn require_attachments_dir(&self) -> Result<&Path, AcpSessionError> {
        self.effective_attachments_dir().ok_or_else(|| {
            AcpSessionError::InvalidParams("ACP attachments directory is not configured".into())
        })
    }

    fn prepare_attachment_paths_iter<'a, I>(
        &self,
        session_id: &str,
        count_hint: usize,
        paths: I,
    ) -> Result<Vec<AcpPromptAttachment>, AcpSessionError>
    where
        I: Iterator<Item = &'a Path>,
    {
        if count_hint > ACP_MAX_ATTACHMENTS_PER_PROMPT {
            return Err(AcpSessionError::InvalidParams(format!(
                "too many attachments: {} exceeds maximum of {}",
                count_hint, ACP_MAX_ATTACHMENTS_PER_PROMPT
            )));
        }
        let dir = self.require_attachments_dir()?;
        let mut prepared = Vec::with_capacity(count_hint);
        for path in paths {
            let att = prepare_attachment_from_local_path(dir, session_id, path)?;
            prepared.push(att);
        }
        Ok(prepared)
    }

    pub fn prepare_attachment_paths(
        &self,
        session_id: &str,
        paths: &[PathBuf],
    ) -> Result<Vec<AcpPromptAttachment>, AcpSessionError> {
        self.prepare_attachment_paths_iter(
            session_id,
            paths.len(),
            paths.iter().map(PathBuf::as_path),
        )
    }

    pub fn prepare_attachment_path_strings(
        &self,
        session_id: &str,
        paths: &[String],
    ) -> Result<Vec<AcpPromptAttachment>, AcpSessionError> {
        self.prepare_attachment_paths_iter(
            session_id,
            paths.len(),
            paths
                .iter()
                .map(|raw| raw.trim())
                .filter(|s| !s.is_empty())
                .map(Path::new),
        )
    }

    pub fn save_inline_attachment(
        &self,
        session_id: &str,
        name: &str,
        mime_type: &str,
        base64_data: &str,
        kind: Option<AcpAttachmentKind>,
    ) -> Result<AcpPromptAttachment, AcpSessionError> {
        let max_b64_len = (ACP_MAX_FILE_ATTACHMENT_BYTES as usize)
            .saturating_mul(4)
            .div_ceil(3)
            .saturating_add(1024);
        if base64_data.len() > max_b64_len {
            return Err(AcpSessionError::InvalidParams(format!(
                "attachment payload exceeds maximum size of {} bytes",
                ACP_MAX_FILE_ATTACHMENT_BYTES
            )));
        }
        let dir = self.require_attachments_dir()?;
        let bytes = decode_base64(base64_data)?;
        Ok(save_managed_attachment_bytes(
            dir, session_id, name, mime_type, &bytes, kind,
        )?)
    }

    pub fn read_attachment_preview(&self, path: &str) -> Result<String, AcpSessionError> {
        let dir = self.require_attachments_dir()?;
        Ok(read_managed_image_preview_data_url(dir, Path::new(path))?)
    }
}
