use super::{truncate_utf8, EventBus};
use crate::command_path::{is_resolved_command_forbidden_shell, LocalCommandEnv};
use crate::error::BusError;
use crate::privacy::redact_sensitive_string;
use serde_json::{json, Map, Value};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;
use tokio::task::JoinHandle;
use tracing::warn;
use widget_pkg::{
    resolve_command_args, validate_local_command, DataSourceSpec, WidgetPackage,
    DEFAULT_LOCAL_COMMAND_TIMEOUT_SEC, MAX_LOCAL_COMMAND_TIMEOUT_SEC,
};

impl EventBus {
    pub fn set_local_command_env_for_test(&self, env: Option<LocalCommandEnv>) {
        if let Ok(mut guard) = self.scheduler.local_command_env_override.write() {
            *guard = env;
        }
    }

    pub fn set_local_command_timeout_for_test(&self, timeout: Option<Duration>) {
        if let Ok(mut guard) = self.scheduler.local_command_timeout_override.write() {
            *guard = timeout;
        }
    }

    fn resolve_local_command_env(&self) -> LocalCommandEnv {
        self.scheduler
            .local_command_env_override
            .read()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(LocalCommandEnv::from_system)
    }

    fn resolve_local_command_timeout(&self, source_timeout_sec: Option<u64>) -> Duration {
        if let Some(override_dur) = self
            .scheduler
            .local_command_timeout_override
            .read()
            .ok()
            .and_then(|g| *g)
        {
            return override_dur;
        }
        let secs = source_timeout_sec
            .unwrap_or(DEFAULT_LOCAL_COMMAND_TIMEOUT_SEC)
            .clamp(1, MAX_LOCAL_COMMAND_TIMEOUT_SEC);
        Duration::from_secs(secs)
    }

    /// Execute an allowlisted `local_command` without publishing to the Event Bus or logging stdout
    /// (used by card-level `resolvers` to safely obtain temporary credentials or metadata).
    pub(crate) async fn run_local_command_raw(
        &self,
        cmd_name: &str,
        resolved_args: &[String],
        timeout_sec: Option<u64>,
        permissions: &widget_pkg::WidgetPermissions,
    ) -> Result<String, BusError> {
        validate_local_command(cmd_name, permissions)?;
        let resolved = self
            .resolve_local_command_env()
            .resolve_executable(cmd_name);
        if is_resolved_command_forbidden_shell(&resolved.program) {
            return Err(BusError::WidgetPkg(
                widget_pkg::WidgetPkgError::ShellCommandForbidden(cmd_name.to_string()),
            ));
        }

        let command_timeout = self.resolve_local_command_timeout(timeout_sec);
        let mut cmd = Command::new(&resolved.program);
        if let Some(ref path_env) = resolved.path_env {
            cmd.env("PATH", path_env);
        }
        cmd.args(resolved_args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let output = match tokio::time::timeout(command_timeout, cmd.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(err)) => {
                let safe_error =
                    sanitize_command_error(&format!("failed to execute '{cmd_name}': {err}"));
                return Err(BusError::InvalidConfig(safe_error));
            }
            Err(_) => {
                return Err(BusError::InvalidConfig(format_command_timeout_error(
                    cmd_name,
                    command_timeout,
                )));
            }
        };

        if !output.status.success() {
            let code = output.status.code().unwrap_or(-1);
            let stderr_raw = String::from_utf8_lossy(&output.stderr);
            let safe_stderr = sanitize_command_error(&stderr_raw);
            return Err(BusError::InvalidConfig(if safe_stderr.is_empty() {
                format!("command '{cmd_name}' exited with code {code}")
            } else {
                format!("command '{cmd_name}' exited with code {code}: {safe_stderr}")
            }));
        }

        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(stdout)
    }

    pub(super) fn spawn_local_command_source(
        &self,
        pkg: &WidgetPackage,
        src: &DataSourceSpec,
        effective_config: &Map<String, Value>,
        pause_when_hidden: bool,
    ) -> Result<Option<JoinHandle<()>>, BusError> {
        let Some(interval_secs) = Self::resolve_source_interval(pkg, src, effective_config) else {
            return Ok(None);
        };
        let widget_id = pkg.manifest.id.clone();
        let source = src.clone();
        let permissions = pkg.manifest.permissions.clone();
        let Some(cmd_name) = source.command.clone() else {
            return Ok(None);
        };
        let resolved_args =
            match resolve_command_args(&source.args, &pkg.manifest.config_schema, effective_config)
            {
                Ok(args) => args,
                Err(err) => {
                    warn!(
                        widget_id = %widget_id,
                        source_id = %source.id,
                        error = %err,
                        "skipping local_command source due to unresolved or disallowed args config"
                    );
                    return Ok(None);
                }
            };

        let bus = self.clone();
        let handle = self.spawn_source(async move {
            let base_interval = Duration::from_secs(interval_secs);
            let event_source = format!("cmd:{}:{}", widget_id, source.id);
            loop {
                if let Err(err) = validate_local_command(&cmd_name, &permissions) {
                    let safe_err = sanitize_command_error(&err.to_string());
                    warn!(widget_id = %widget_id, source_id = %source.id, command = %cmd_name, error = %safe_err, "blocked local_command");
                    bus.publish(
                        source.topic.clone(),
                        local_command_error_payload(
                            &cmd_name,
                            &safe_err,
                            "permission_denied",
                            false,
                        ),
                        event_source.clone(),
                    );
                    break;
                }

                let resolved = bus.resolve_local_command_env().resolve_executable(&cmd_name);
                if is_resolved_command_forbidden_shell(&resolved.program) {
                    let safe_err = format!(
                        "blocked local_command '{cmd_name}': resolved target is a forbidden shell"
                    );
                    warn!(widget_id = %widget_id, source_id = %source.id, command = %cmd_name, "blocked local_command resolving to forbidden shell");
                    bus.publish(
                        source.topic.clone(),
                        local_command_error_payload(
                            &cmd_name,
                            &safe_err,
                            "permission_denied",
                            false,
                        ),
                        event_source.clone(),
                    );
                    break;
                }

                let command_timeout = bus.resolve_local_command_timeout(source.timeout_sec);
                let mut cmd = Command::new(&resolved.program);
                if let Some(ref path_env) = resolved.path_env {
                    cmd.env("PATH", path_env);
                }
                cmd.args(&resolved_args)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true);

                let payload = match tokio::time::timeout(command_timeout, cmd.output()).await {
                    Ok(Ok(output)) => parse_local_command_output(output),
                    Ok(Err(err)) => {
                        let error_kind = classify_io_error_kind(err.kind());
                        let safe_error = sanitize_command_error(&format!(
                            "failed to execute '{cmd_name}': {err}"
                        ));
                        warn!(
                            widget_id = %widget_id,
                            source_id = %source.id,
                            command = %cmd_name,
                            error_kind = %error_kind,
                            error = %safe_error,
                            "local_command failed to start"
                        );
                        local_command_error_payload(&cmd_name, &safe_error, error_kind, false)
                    }
                    Err(_) => {
                        let error_msg = format_command_timeout_error(&cmd_name, command_timeout);
                        warn!(
                            widget_id = %widget_id,
                            source_id = %source.id,
                            command = %cmd_name,
                            timeout_ms = command_timeout.as_millis() as u64,
                            "local_command timed out"
                        );
                        local_command_error_payload(&cmd_name, &error_msg, "timeout", true)
                    }
                };
                bus.publish(source.topic.clone(), payload, event_source.clone());

                bus.sleep_for_poll_with_pause(
                    base_interval,
                    source.priority.as_deref(),
                    pause_when_hidden,
                )
                .await;
            }
        })?;
        Ok(Some(handle))
    }
}

fn local_command_error_payload(
    cmd_name: &str,
    error: &str,
    error_kind: &str,
    timed_out: bool,
) -> Value {
    json!({
        "status": "error",
        "error": error,
        "errorKind": error_kind,
        "command": cmd_name,
        "exitCode": -1,
        "timedOut": timed_out,
        "stdout": ""
    })
}

fn parse_local_command_output(output: std::process::Output) -> Value {
    let stdout = String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_string();
    let stderr_raw = String::from_utf8_lossy(&output.stderr)
        .trim_end()
        .to_string();
    let code = output.status.code().unwrap_or(-1);
    serde_json::from_str::<Value>(&stdout).unwrap_or_else(|_| {
        let mut obj = Map::new();
        obj.insert("stdout".into(), json!(stdout));
        obj.insert("exitCode".into(), json!(code));
        obj.insert(
            "status".into(),
            json!(if output.status.success() {
                "ok"
            } else {
                "error"
            }),
        );
        if !output.status.success() {
            obj.insert("timedOut".into(), json!(false));
            let safe_stderr = sanitize_command_error(&stderr_raw);
            if !safe_stderr.is_empty() {
                obj.insert("stderr".into(), json!(safe_stderr));
                obj.insert("error".into(), json!(safe_stderr));
            }
        }
        Value::Object(obj)
    })
}

fn classify_io_error_kind(kind: std::io::ErrorKind) -> &'static str {
    match kind {
        std::io::ErrorKind::NotFound => "not_found",
        std::io::ErrorKind::PermissionDenied => "permission_denied",
        _ => "spawn_failed",
    }
}

fn sanitize_command_error(raw: &str) -> String {
    let redacted = redact_sensitive_string(raw.trim(), &[]);
    truncate_utf8(&redacted, 1024)
}

fn format_command_timeout_error(cmd_name: &str, timeout: Duration) -> String {
    if timeout.subsec_nanos() == 0 {
        format!(
            "command '{cmd_name}' timed out after {}s",
            timeout.as_secs()
        )
    } else {
        format!(
            "command '{cmd_name}' timed out after {}ms",
            timeout.as_millis()
        )
    }
}
