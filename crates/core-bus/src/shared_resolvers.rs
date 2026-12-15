use crate::bus::EventBus;
use crate::error::BusError;
use hub_contracts::events::{HubEvent, HubSharedResolversUpdatedPayload, HubWidgetUpdatedPayload};
use std::collections::HashSet;
use widget_pkg::{
    collect_template_resolver_ids, collect_value_resolver_ids, extract_host_authority,
    rewrite_template_resolver_to_shared, rewrite_value_resolver_to_shared, ActionSpec,
    DataSourceSpec, PromoteWidgetResolverResult, ResolverSpec, ResolverStepKind,
    SharedResolverSpec, SharedResolverSummary, SharedResolverTestResult, WidgetPackage,
    WidgetPermissions,
};

fn widget_references_shared_resolver(pkg: &WidgetPackage, shared_id: &str) -> bool {
    if pkg
        .manifest
        .permissions
        .resolvers
        .iter()
        .any(|id| id == shared_id)
    {
        return true;
    }
    if pkg
        .manifest
        .artifact
        .as_ref()
        .and_then(|a| a.live_proposal.as_ref())
        .is_some_and(|p| p.permissions.resolvers.iter().any(|id| id == shared_id))
    {
        return true;
    }
    false
}

fn match_permission_host_entry(raw_url: &str, allowed_entries: &[String]) -> Option<String> {
    let authority = extract_host_authority(raw_url).ok()?;
    let host_only = authority.split(':').next().unwrap_or(&authority);
    allowed_entries
        .iter()
        .find(|entry| entry.as_str() == authority || entry.as_str() == host_only)
        .cloned()
        .or(Some(authority))
}

fn source_references_private_resolver(src: &DataSourceSpec, private_id: &str) -> bool {
    let mut ids = Vec::new();
    let _ = collect_template_resolver_ids(&src.url, &mut ids);
    for v in src.headers.values() {
        let _ = collect_template_resolver_ids(v, &mut ids);
    }
    if let Some(body) = &src.body {
        let _ = collect_value_resolver_ids(body, &mut ids);
    }
    ids.iter().any(|id| id == private_id)
        || src
            .invalidate_on
            .iter()
            .any(|rule| rule.resolver_id == private_id)
}

fn action_references_private_resolver(action: &ActionSpec, private_id: &str) -> bool {
    let mut ids = Vec::new();
    let _ = collect_template_resolver_ids(&action.url, &mut ids);
    for v in action.headers.values() {
        let _ = collect_template_resolver_ids(v, &mut ids);
    }
    if let Some(body) = &action.body {
        let _ = collect_value_resolver_ids(body, &mut ids);
    }
    ids.iter().any(|id| id == private_id)
        || action
            .invalidate_on
            .iter()
            .any(|rule| rule.resolver_id == private_id)
}

fn rewrite_sources_and_actions_to_shared(
    sources: &mut [DataSourceSpec],
    actions: &mut [ActionSpec],
    resolvers: &mut Vec<ResolverSpec>,
    permissions: &mut WidgetPermissions,
    private_id: &str,
    shared_id: &str,
) {
    resolvers.retain(|r| r.id != private_id);

    for res in resolvers.iter_mut() {
        for step in &mut res.steps {
            step.url = rewrite_template_resolver_to_shared(&step.url, private_id, shared_id);
            for val in step.headers.values_mut() {
                *val = rewrite_template_resolver_to_shared(val, private_id, shared_id);
            }
            if let Some(body) = &mut step.body {
                *body = rewrite_value_resolver_to_shared(body, private_id, shared_id);
            }
            for arg in &mut step.args {
                *arg = rewrite_template_resolver_to_shared(arg, private_id, shared_id);
            }
        }
    }

    for src in sources.iter_mut() {
        src.url = rewrite_template_resolver_to_shared(&src.url, private_id, shared_id);
        for val in src.headers.values_mut() {
            *val = rewrite_template_resolver_to_shared(val, private_id, shared_id);
        }
        if let Some(body) = &mut src.body {
            *body = rewrite_value_resolver_to_shared(body, private_id, shared_id);
        }
        for rule in &mut src.invalidate_on {
            if rule.resolver_id == private_id {
                rule.resolver_id = format!("shared:{shared_id}");
            }
        }
    }

    for action in actions.iter_mut() {
        action.url = rewrite_template_resolver_to_shared(&action.url, private_id, shared_id);
        for val in action.headers.values_mut() {
            *val = rewrite_template_resolver_to_shared(val, private_id, shared_id);
        }
        if let Some(body) = &mut action.body {
            *body = rewrite_value_resolver_to_shared(body, private_id, shared_id);
        }
        for rule in &mut action.invalidate_on {
            if rule.resolver_id == private_id {
                rule.resolver_id = format!("shared:{shared_id}");
            }
        }
    }

    if !permissions.resolvers.iter().any(|id| id == shared_id) {
        permissions.resolvers.push(shared_id.to_string());
    }
}

impl EventBus {
    /// Collect plaintext values for all `{{secret:...}}` keys referenced by a `SharedResolverSpec`
    /// plus all keys in the workspace secret store, strictly for in-memory redaction.
    pub fn collect_shared_resolver_secret_plaintexts(
        &self,
        spec: &SharedResolverSpec,
    ) -> Vec<String> {
        let mut keys = self.store().list_secret_keys().unwrap_or_default();
        for key in spec.collect_secret_names() {
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
        let mut plaintexts = Vec::new();
        for key in keys {
            if let Ok(Some(secret)) = self.proxy().secrets().get_secret(&key) {
                if secret.len() >= 4 && !plaintexts.contains(&secret) {
                    plaintexts.push(secret);
                }
            }
        }
        plaintexts
    }

    fn build_shared_resolver_summary(
        &self,
        spec: SharedResolverSpec,
        widgets: &[WidgetPackage],
    ) -> SharedResolverSummary {
        let status = self
            .resolvers()
            .shared_status(&spec.id, spec.failure_threshold);
        let has_sensitive_vars = spec.has_sensitive_vars();
        let exported_var_names = spec.exported_var_names();
        let mut referenced_widget_ids: Vec<String> = widgets
            .iter()
            .filter(|pkg| widget_references_shared_resolver(pkg, &spec.id))
            .map(|pkg| pkg.manifest.id.clone())
            .collect();
        referenced_widget_ids.sort();
        let referenced_widget_count = referenced_widget_ids.len();
        SharedResolverSummary {
            spec,
            status,
            has_sensitive_vars,
            exported_var_names,
            referenced_widget_ids,
            referenced_widget_count,
        }
    }

    /// List all workspace-level shared resolvers with live runtime status and referencing card counts.
    pub fn list_shared_resolvers(&self) -> Result<Vec<SharedResolverSummary>, BusError> {
        let specs = self.store().list_shared_resolvers()?;
        let widgets = self.store().list_widgets()?;
        Ok(specs
            .into_iter()
            .map(|spec| self.build_shared_resolver_summary(spec, &widgets))
            .collect())
    }

    /// Fetch a single workspace shared resolver summary by ID.
    pub fn get_shared_resolver_summary(
        &self,
        id: &str,
    ) -> Result<Option<SharedResolverSummary>, BusError> {
        let Some(spec) = self.store().get_shared_resolver(id)? else {
            return Ok(None);
        };
        let widgets = self.store().list_widgets()?;
        Ok(Some(self.build_shared_resolver_summary(spec, &widgets)))
    }

    /// Create or update a workspace shared resolver, clearing any stale cached entry & circuit breaker
    /// and rescheduling widgets that depend on it.
    pub fn save_shared_resolver(
        &self,
        spec: SharedResolverSpec,
    ) -> Result<SharedResolverSummary, BusError> {
        let saved = self.store().upsert_shared_resolver(&spec, Self::now_ms())?;
        self.resolvers().reset_shared(&saved.id);

        let widgets = self.store().list_widgets()?;
        if self.resolve_runtime_handle().is_ok() {
            for pkg in &widgets {
                if pkg
                    .manifest
                    .permissions
                    .resolvers
                    .iter()
                    .any(|id| id == &saved.id)
                {
                    let _ = self.schedule_widget_sources(pkg);
                }
            }
        }

        self.publish_hub(
            HubEvent::SharedResolversUpdated(HubSharedResolversUpdatedPayload {
                action: "saved".to_string(),
                resolver_id: saved.id.clone(),
                ok: None,
                source_widget_id: None,
            }),
            "ui:shared_resolvers.save",
        );

        Ok(self.build_shared_resolver_summary(saved, &widgets))
    }

    /// Delete a workspace shared resolver and immediately wipe any cached values in RAM.
    pub fn delete_shared_resolver(&self, id: &str) -> Result<bool, BusError> {
        let deleted = self.store().delete_shared_resolver(id)?;
        self.resolvers().remove_shared(id);
        if deleted {
            self.publish_hub(
                HubEvent::SharedResolversUpdated(HubSharedResolversUpdatedPayload {
                    action: "deleted".to_string(),
                    resolver_id: id.to_string(),
                    ok: None,
                    source_widget_id: None,
                }),
                "ui:shared_resolvers.delete",
            );
        }
        Ok(deleted)
    }

    /// Clear cached values and reset the circuit breaker for a workspace shared resolver,
    /// waking up any referencing cards.
    pub fn reset_shared_resolver(&self, id: &str) -> Result<SharedResolverSummary, BusError> {
        let spec = self
            .store()
            .get_shared_resolver(id)?
            .ok_or_else(|| BusError::SharedResolverNotFound(id.to_string()))?;
        self.resolvers().reset_shared(id);

        let widgets = self.store().list_widgets()?;
        if self.resolve_runtime_handle().is_ok() {
            for pkg in &widgets {
                if pkg
                    .manifest
                    .permissions
                    .resolvers
                    .iter()
                    .any(|rid| rid == id)
                {
                    let _ = self.schedule_widget_sources(pkg);
                }
            }
        }

        self.publish_hub(
            HubEvent::SharedResolversUpdated(HubSharedResolversUpdatedPayload {
                action: "reset".to_string(),
                resolver_id: id.to_string(),
                ok: None,
                source_widget_id: None,
            }),
            "ui:shared_resolvers.reset",
        );

        Ok(self.build_shared_resolver_summary(spec, &widgets))
    }

    /// Run a manual test execution against either a saved shared resolver ID or an unsaved draft spec.
    /// Guarantees zero sensitive plaintext in the returned previews or error string.
    pub async fn test_shared_resolver(
        &self,
        id: Option<&str>,
        draft_spec: Option<SharedResolverSpec>,
    ) -> Result<SharedResolverTestResult, BusError> {
        let (spec, update_saved_cache) = match (id, draft_spec) {
            (_, Some(spec)) => {
                let exists = self.store().get_shared_resolver(&spec.id)?.is_some();
                (spec, exists)
            }
            (Some(target_id), None) => {
                let spec = self
                    .store()
                    .get_shared_resolver(target_id)?
                    .ok_or_else(|| BusError::SharedResolverNotFound(target_id.to_string()))?;
                (spec, true)
            }
            (None, None) => {
                return Err(BusError::InvalidConfig(
                    "either shared resolver id or draft spec must be provided".into(),
                ));
            }
        };

        let known_secrets = self.collect_shared_resolver_secret_plaintexts(&spec);
        let result = self
            .resolvers()
            .test_shared_once(self, &spec, &known_secrets, update_saved_cache)
            .await;

        if result.ok && update_saved_cache {
            self.publish_hub(
                HubEvent::SharedResolversUpdated(HubSharedResolversUpdatedPayload {
                    action: "tested".to_string(),
                    resolver_id: spec.id,
                    ok: Some(true),
                    source_widget_id: None,
                }),
                "ui:shared_resolvers.test",
            );
        }

        Ok(result)
    }

    /// One-click promotion of a card's private resolver into a workspace-level shared resolver.
    /// Atomically validates the new shared resolver and rewrites the source card to reference
    /// `{{shared:<sharedId>.<var>}}` with `permissions.resolvers` declared.
    pub fn promote_widget_resolver_to_shared(
        &self,
        widget_id: &str,
        private_resolver_id: &str,
        shared_id: &str,
        name: Option<&str>,
        description: Option<&str>,
        allowed_target_hosts: Option<Vec<String>>,
    ) -> Result<PromoteWidgetResolverResult, BusError> {
        let clean_shared_id = shared_id.trim();
        if self.store().get_shared_resolver(clean_shared_id)?.is_some() {
            return Err(BusError::SharedResolverAlreadyExists(
                clean_shared_id.to_string(),
            ));
        }

        let mut pkg = self
            .store()
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let priv_spec = pkg
            .manifest
            .resolvers
            .iter()
            .find(|r| r.id == private_resolver_id)
            .cloned()
            .ok_or_else(|| BusError::ResolverFailed {
                resolver_id: private_resolver_id.to_string(),
                message: format!(
                    "private resolver '{private_resolver_id}' not found on widget '{widget_id}'"
                ),
            })?;

        // Derive least-privilege permissions required by the promoted resolver's own steps.
        let mut net_set: Vec<String> = Vec::new();
        let mut cmd_set: Vec<String> = Vec::new();
        for step in &priv_spec.steps {
            match step.step_type {
                ResolverStepKind::Http => {
                    if let Some(host) =
                        match_permission_host_entry(&step.url, &pkg.manifest.permissions.network)
                    {
                        if !net_set.contains(&host) {
                            net_set.push(host);
                        }
                    }
                }
                ResolverStepKind::LocalCommand => {
                    if let Some(cmd) = step
                        .command
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        if !cmd_set.iter().any(|c| c == cmd) {
                            cmd_set.push(cmd.to_string());
                        }
                    }
                }
            }
        }

        // Determine allowedTargetHosts: caller-specified list, or auto-inferred from downstream
        // sources/actions on this card that consume the promoted resolver.
        let inferred_hosts: Vec<String> = match allowed_target_hosts
            .map(|list| {
                list.into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            })
            .filter(|list| !list.is_empty())
        {
            Some(explicit) => explicit,
            None => {
                let mut seen = HashSet::new();
                let mut hosts = Vec::new();
                for src in &pkg.manifest.sources {
                    if src.source_type == "http_poll"
                        && source_references_private_resolver(src, private_resolver_id)
                    {
                        if let Some(host) =
                            match_permission_host_entry(&src.url, &pkg.manifest.permissions.network)
                        {
                            if seen.insert(host.clone()) {
                                hosts.push(host);
                            }
                        }
                    }
                }
                for action in &pkg.manifest.actions {
                    if action.effective_kind() == "http_webhook"
                        && action_references_private_resolver(action, private_resolver_id)
                    {
                        if let Some(host) = match_permission_host_entry(
                            &action.url,
                            &pkg.manifest.permissions.network,
                        ) {
                            if seen.insert(host.clone()) {
                                hosts.push(host);
                            }
                        }
                    }
                }
                hosts
            }
        };

        let display_name = name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                priv_spec
                    .label
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or(clean_shared_id)
            .to_string();

        let shared_spec = SharedResolverSpec {
            id: clean_shared_id.to_string(),
            name: display_name,
            description: description
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            steps: priv_spec.steps.clone(),
            cache_ttl_sec: priv_spec.cache_ttl_sec,
            ttl_from: priv_spec.ttl_from.clone(),
            refresh_skew_sec: priv_spec.refresh_skew_sec,
            failure_threshold: priv_spec.failure_threshold,
            allowed_target_hosts: inferred_hosts,
            permissions: WidgetPermissions {
                network: net_set,
                commands: cmd_set,
                resolvers: vec![],
            },
            created_at: 0,
            updated_at: 0,
        };
        shared_spec.validate()?;

        // Rewrite card manifest (and liveProposal if present) atomically before saving either record.
        rewrite_sources_and_actions_to_shared(
            &mut pkg.manifest.sources,
            &mut pkg.manifest.actions,
            &mut pkg.manifest.resolvers,
            &mut pkg.manifest.permissions,
            private_resolver_id,
            clean_shared_id,
        );
        if let Some(art) = pkg.manifest.artifact.as_mut() {
            if let Some(proposal) = art.live_proposal.as_mut() {
                rewrite_sources_and_actions_to_shared(
                    &mut proposal.sources,
                    &mut proposal.actions,
                    &mut proposal.resolvers,
                    &mut proposal.permissions,
                    private_resolver_id,
                    clean_shared_id,
                );
            }
        }
        pkg.validate()?;

        let now = Self::now_ms();
        let saved_shared = self.store().upsert_shared_resolver(&shared_spec, now)?;
        self.store().upsert_widget(&pkg, now)?;
        self.resolvers()
            .reset_resolver(widget_id, private_resolver_id);

        if self.resolve_runtime_handle().is_ok() {
            let _ = self.schedule_widget_sources(&pkg);
        }

        self.publish_hub(
            HubEvent::SharedResolversUpdated(HubSharedResolversUpdatedPayload {
                action: "promoted".to_string(),
                resolver_id: saved_shared.id.clone(),
                ok: None,
                source_widget_id: Some(widget_id.to_string()),
            }),
            "ui:shared_resolvers.promote",
        );
        self.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(widget_id.to_string()),
                promoted_shared_resolver_id: Some(saved_shared.id.clone()),
                ..Default::default()
            }),
            "ui:shared_resolvers.promote",
        );

        let widgets = self.store().list_widgets()?;
        let summary = self.build_shared_resolver_summary(saved_shared, &widgets);
        Ok(PromoteWidgetResolverResult {
            shared_resolver: summary,
            updated_widget: pkg,
        })
    }
}
