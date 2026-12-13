use super::EventBus;
use crate::error::BusError;
use hub_contracts::bus::WidgetConfigRecord;
use serde_json::{Map, Value};
use widget_pkg::{
    collect_value_secret_names, is_secret_config_field, missing_required_config_keys,
    parse_template_tokens, resolve_effective_config, validate_config_values,
    value_contains_secret_template, TemplateToken, WidgetPackage,
};

impl EventBus {
    pub fn is_widget_ai_readable(&self, pkg: &WidgetPackage) -> Result<bool, BusError> {
        if let Some(override_flag) = self.store.get_widget_ai_readable(&pkg.manifest.id)? {
            return Ok(override_flag);
        }
        if !pkg.manifest.allow_ai_read {
            return Ok(false);
        }
        if let Some(cfg_rec) = self.store.get_widget_config(&pkg.manifest.id)? {
            if let Some(obj) = cfg_rec.config.as_object() {
                if obj.get("allowAiRead").and_then(Value::as_bool) == Some(false)
                    || obj.get("allowExternalAiRead").and_then(Value::as_bool) == Some(false)
                {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    pub fn set_widget_ai_readable(
        &self,
        widget_id: &str,
        allow_ai_read: bool,
    ) -> Result<bool, BusError> {
        if self.store.get_widget(widget_id)?.is_none() {
            return Err(BusError::WidgetNotFound(widget_id.to_string()));
        }
        self.store
            .set_widget_ai_readable(widget_id, allow_ai_read, Self::now_ms())?;
        Ok(allow_ai_read)
    }

    pub fn collect_widget_secret_plaintexts(
        &self,
        pkg: &WidgetPackage,
        raw_config: Option<&Value>,
    ) -> Vec<String> {
        let mut key_names = self.store.list_secret_keys().unwrap_or_default();

        for src in &pkg.manifest.sources {
            for hdr_val in src.headers.values() {
                if let Ok(tokens) = parse_template_tokens(hdr_val) {
                    for tok in tokens {
                        if let TemplateToken::Secret(name) = tok {
                            key_names.push(name);
                        }
                    }
                }
            }
            if let Some(body) = &src.body {
                collect_value_secret_names(body, &mut key_names);
            }
        }

        for action in &pkg.manifest.actions {
            for hdr_val in action.headers.values() {
                if let Ok(tokens) = parse_template_tokens(hdr_val) {
                    for tok in tokens {
                        if let TemplateToken::Secret(name) = tok {
                            key_names.push(name);
                        }
                    }
                }
            }
            if let Some(body) = &action.body {
                collect_value_secret_names(body, &mut key_names);
            }
        }

        for resolver in &pkg.manifest.resolvers {
            for step in &resolver.steps {
                for hdr_val in step.headers.values() {
                    if let Ok(tokens) = parse_template_tokens(hdr_val) {
                        for tok in tokens {
                            if let TemplateToken::Secret(name) = tok {
                                key_names.push(name);
                            }
                        }
                    }
                }
                if let Some(body) = &step.body {
                    collect_value_secret_names(body, &mut key_names);
                }
            }
        }

        for shared_id in &pkg.manifest.permissions.resolvers {
            if let Ok(Some(shared_spec)) = self.store.get_shared_resolver(shared_id) {
                key_names.extend(shared_spec.collect_secret_names());
            }
        }

        if let Some(Value::Object(cfg_map)) = raw_config {
            for (k, v) in cfg_map {
                if is_secret_config_field(&pkg.manifest.config_schema, k) {
                    if let Some(name) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        key_names.push(name.to_string());
                    }
                }
            }
        }

        key_names.sort();
        key_names.dedup();

        let mut plaintexts = Vec::new();
        for key_name in key_names {
            if let Ok(Some(secret)) = self.proxy.secrets().get_secret(&key_name) {
                if secret.len() >= 4 && !plaintexts.contains(&secret) {
                    plaintexts.push(secret);
                }
            }
        }
        plaintexts
    }

    pub fn collect_all_secret_plaintexts(&self) -> Vec<String> {
        let mut plaintexts = Vec::new();
        for key_name in self.store.list_secret_keys().unwrap_or_default() {
            if let Ok(Some(secret)) = self.proxy.secrets().get_secret(&key_name) {
                if secret.len() >= 4 && !plaintexts.contains(&secret) {
                    plaintexts.push(secret);
                }
            }
        }
        plaintexts
    }

    pub fn load_effective_config_map(
        &self,
        pkg: &WidgetPackage,
    ) -> Result<Map<String, Value>, BusError> {
        self.load_effective_config(pkg)
    }

    pub fn load_effective_config(
        &self,
        pkg: &WidgetPackage,
    ) -> Result<Map<String, Value>, BusError> {
        let saved = self.store.get_widget_config(&pkg.manifest.id)?;
        Ok(resolve_effective_config(
            &pkg.manifest.config_schema,
            saved.as_ref().map(|r| &r.config),
        ))
    }

    pub(super) fn has_missing_required_config(
        &self,
        pkg: &WidgetPackage,
        effective: &Map<String, Value>,
    ) -> Result<Vec<String>, BusError> {
        let mut missing = missing_required_config_keys(&pkg.manifest.config_schema, effective);
        if let Some(req) = pkg
            .manifest
            .config_schema
            .get("required")
            .and_then(Value::as_array)
        {
            for item in req {
                let Some(key) = item.as_str() else {
                    continue;
                };
                if missing.iter().any(|m| m == key) {
                    continue;
                }
                if is_secret_config_field(&pkg.manifest.config_schema, key) {
                    let Some(secret_name) = effective
                        .get(key)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    else {
                        missing.push(key.to_string());
                        continue;
                    };
                    if self.proxy.secrets().get_secret(secret_name)?.is_none() {
                        missing.push(key.to_string());
                    }
                }
            }
        }
        Ok(missing)
    }

    /// Persist and validate widget configuration, then immediately hot-restart the widget's
    /// scheduled data sources so `{{config:<key>}}` updates take effect right away.
    pub fn update_widget_config(
        &self,
        widget_id: &str,
        config: Value,
    ) -> Result<WidgetConfigRecord, BusError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let normalized = validate_config_values(&pkg.manifest.config_schema, &config)?;
        let effective = resolve_effective_config(
            &pkg.manifest.config_schema,
            Some(&Value::Object(normalized.clone())),
        );

        for (key, val) in &effective {
            if is_secret_config_field(&pkg.manifest.config_schema, key) {
                if let Some(secret_name) = val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    if self.proxy.secrets().get_secret(secret_name)?.is_none() {
                        return Err(BusError::SecretNotFound(secret_name.to_string()));
                    }
                }
            }
        }

        let config_val = Value::Object(normalized);
        let now = Self::now_ms();
        self.store.save_widget_config(widget_id, &config_val, now)?;
        self.schedule_widget_sources(&pkg)?;

        Ok(WidgetConfigRecord {
            widget_id: widget_id.to_string(),
            config: config_val,
            updated_at: now,
        })
    }

    /// Re-evaluate and restart sources for any installed widget or workspace shared resolver
    /// whose manifest, steps, or config schema references encrypted secrets (e.g. after creating,
    /// updating, or deleting a secret in the vault).
    pub fn refresh_secret_dependent_sources(&self) -> Result<(), BusError> {
        self.refresh_secret_dependent_sources_for_key(None)
    }

    /// Targeted variant of `refresh_secret_dependent_sources` for a specific secret key update.
    /// Automatically resets in-memory cache and circuit breakers for any shared resolver referencing
    /// that secret (or any secret when `changed_key` is `None`) and reschedules dependent cards.
    pub fn refresh_secret_dependent_sources_for_key(
        &self,
        changed_key: Option<&str>,
    ) -> Result<(), BusError> {
        let mut reset_shared_ids: Vec<String> = Vec::new();
        if let Ok(shared_list) = self.store.list_shared_resolvers() {
            for sr in shared_list {
                let referenced_secrets = sr.collect_secret_names();
                let affected = match changed_key {
                    Some(k) => referenced_secrets.iter().any(|name| name == k),
                    None => !referenced_secrets.is_empty(),
                };
                if affected {
                    self.resolvers().reset_shared(&sr.id);
                    reset_shared_ids.push(sr.id);
                }
            }
        }

        let widgets = self.store.list_widgets()?;
        let has_runtime = self.resolve_runtime_handle().is_ok();
        for pkg in widgets {
            let uses_secret_field = pkg
                .manifest
                .config_schema
                .get("properties")
                .and_then(Value::as_object)
                .is_some_and(|props| {
                    props
                        .keys()
                        .any(|k| is_secret_config_field(&pkg.manifest.config_schema, k))
                });
            let uses_secret_source = pkg.manifest.sources.iter().any(|s| {
                s.headers.values().any(|v| v.contains("{{secret:"))
                    || s.body.as_ref().is_some_and(value_contains_secret_template)
            });
            let uses_secret_resolver = pkg.manifest.resolvers.iter().any(|r| {
                r.steps.iter().any(|step| {
                    step.headers.values().any(|v| v.contains("{{secret:"))
                        || step
                            .body
                            .as_ref()
                            .is_some_and(value_contains_secret_template)
                })
            });
            let uses_reset_shared = pkg
                .manifest
                .permissions
                .resolvers
                .iter()
                .any(|rid| reset_shared_ids.contains(rid));

            if uses_secret_field || uses_secret_source || uses_secret_resolver {
                self.resolvers().reset_widget(&pkg.manifest.id);
            }
            if has_runtime
                && (uses_secret_field
                    || uses_secret_source
                    || uses_secret_resolver
                    || uses_reset_shared)
            {
                self.schedule_widget_sources(&pkg)?;
            }
        }
        Ok(())
    }
}
