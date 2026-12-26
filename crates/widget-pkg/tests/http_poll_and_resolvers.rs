use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use serde_json::json;
use std::collections::HashMap;
use widget_pkg::{
    lookup_json_path, parse_template_tokens, resolve_source_url_with_vars, ActionSpec,
    ArtifactLiveProposal, DataSourceSpec, HttpContentType, IntervalSpec, JsonPathEqualsCondition,
    RendererKind, ResolverExtractSource, ResolverExtractSpec, ResolverInvalidationRule,
    ResolverSpec, ResolverStepKind, ResolverStepSpec, TemplateToken, WidgetArtifactMeta,
    WidgetManifest, WidgetPermissions, WidgetPkgError, WidgetSize, MAX_RESOLVER_STEPS,
};

fn base_manifest() -> WidgetManifest {
    WidgetManifest {
        schema_version: "1.0".into(),
        id: "com.pulsehub.resolver-test".into(),
        name: "Resolver Test".into(),
        version: "0.1.0".into(),
        author: "test".into(),
        renderer: RendererKind::Schema,
        default_size: WidgetSize { w: 360, h: 220 },
        topics: vec!["metrics.data".into()],
        sources: vec![],
        resolvers: vec![],
        permissions: WidgetPermissions {
            network: vec!["api.internal.local".into(), "auth.internal.local".into()],
            commands: vec!["gh".into()],
            resolvers: vec![],
        },
        config_schema: json!({
            "type": "object",
            "properties": {
                "tenant": { "type": "string", "default": "acme" },
                "apiSecret": { "type": "string", "format": "secret" }
            }
        }),
        actions: vec![],
        notification_presets: vec![],
        i18n: None,
        allow_ai_read: true,
        default_pinned: false,
        artifact: None,
    }
}

#[test]
fn validates_http_poll_body_content_type_and_methods() {
    let mut m = base_manifest();
    m.sources = vec![
        DataSourceSpec {
            id: "json-query".into(),
            source_type: "http_poll".into(),
            url: "https://api.internal.local/v1/query?tenant={{config:tenant}}".into(),
            method: "POST".into(),
            content_type: Some(HttpContentType::Json),
            body: Some(json!({
                "filter": { "tenant": "{{config:tenant}}" },
                "authKey": "{{secret:query_key}}"
            })),
            interval_sec: IntervalSpec::Seconds(30),
            topic: "metrics.data".into(),
            ..DataSourceSpec::default()
        },
        DataSourceSpec {
            id: "form-query".into(),
            source_type: "http_poll".into(),
            url: "https://api.internal.local/v1/form".into(),
            method: "PUT".into(),
            content_type: Some(HttpContentType::Form),
            body: Some(json!({
                "tenant": "{{config:tenant}}",
                "limit": 50
            })),
            interval_sec: IntervalSpec::Seconds(60),
            topic: "metrics.form".into(),
            ..DataSourceSpec::default()
        },
        DataSourceSpec {
            id: "raw-query".into(),
            source_type: "http_poll".into(),
            url: "https://api.internal.local/graphql".into(),
            method: "POST".into(),
            content_type: Some(HttpContentType::Raw),
            body: Some(json!("query { tenant(id: \"{{config:tenant}}\") { id } }")),
            interval_sec: IntervalSpec::Seconds(60),
            topic: "metrics.raw".into(),
            ..DataSourceSpec::default()
        },
    ];
    assert!(m.validate().is_ok());

    // Unsupported HTTP method rejected
    let mut bad_method = m.clone();
    bad_method.sources[0].method = "TRACE".into();
    assert!(matches!(
        bad_method.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    // Form body rejects nested object values
    let mut bad_form = m.clone();
    bad_form.sources[1].body = Some(json!({ "nested": { "a": 1 } }));
    assert!(matches!(
        bad_form.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    // Raw body rejects JSON object
    let mut bad_raw = m.clone();
    bad_raw.sources[2].body = Some(json!({ "not": "raw" }));
    assert!(matches!(
        bad_raw.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    // Non-http_poll source rejects body/contentType/invalidateOn
    let mut bad_cmd_source = base_manifest();
    bad_cmd_source.sources = vec![DataSourceSpec {
        id: "cmd".into(),
        source_type: "local_command".into(),
        command: Some("gh".into()),
        args: vec!["--version".into()],
        interval_sec: IntervalSpec::Seconds(30),
        topic: "metrics.cmd".into(),
        body: Some(json!({"x": 1})),
        ..DataSourceSpec::default()
    }];
    assert!(matches!(
        bad_cmd_source.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));
}

#[test]
fn enforces_resolver_step_limit_and_extract_rules() {
    let mut m = base_manifest();

    // 0 steps rejected
    m.resolvers = vec![ResolverSpec {
        id: "empty".into(),
        steps: vec![],
        ..ResolverSpec::default()
    }];
    assert!(matches!(
        m.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    // Exactly MAX_RESOLVER_STEPS (5) allowed
    let make_step = |idx: usize| ResolverStepSpec {
        id: format!("s{idx}"),
        step_type: ResolverStepKind::Http,
        url: format!("https://auth.internal.local/step/{idx}"),
        method: "GET".into(),
        extract: vec![ResolverExtractSpec {
            name: format!("v{idx}"),
            from: ResolverExtractSource::Json,
            path: Some("value".into()),
            cookie_name: None,
            sensitive: true,
        }],
        ..ResolverStepSpec::default()
    };

    m.resolvers = vec![ResolverSpec {
        id: "five-steps".into(),
        steps: (1..=MAX_RESOLVER_STEPS).map(make_step).collect(),
        ..ResolverSpec::default()
    }];
    assert!(m.validate().is_ok());

    // 6 steps rejected
    m.resolvers[0].steps.push(make_step(MAX_RESOLVER_STEPS + 1));
    assert!(matches!(
        m.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    // Cookie extract without cookieName allowed (extracts whole session Cookie header)
    let mut cookie_manifest = base_manifest();
    cookie_manifest.resolvers = vec![ResolverSpec {
        id: "session".into(),
        steps: vec![ResolverStepSpec {
            id: "login".into(),
            step_type: ResolverStepKind::Http,
            url: "https://auth.internal.local/login".into(),
            method: "POST".into(),
            extract: vec![ResolverExtractSpec {
                name: "session_cookie".into(),
                from: ResolverExtractSource::Cookie,
                path: None,
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        ..ResolverSpec::default()
    }];
    assert!(cookie_manifest.validate().is_ok());

    // Extract source mismatch: stdout on http step rejected
    cookie_manifest.resolvers[0].steps[0].extract[0].from = ResolverExtractSource::Stdout;
    assert!(matches!(
        cookie_manifest.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    // Extract source mismatch: header on local_command step rejected
    let mut cmd_bad_extract = base_manifest();
    cmd_bad_extract.resolvers = vec![ResolverSpec {
        id: "cli_tok".into(),
        steps: vec![ResolverStepSpec {
            id: "run".into(),
            step_type: ResolverStepKind::LocalCommand,
            command: Some("gh".into()),
            args: vec!["auth".into(), "token".into()],
            extract: vec![ResolverExtractSpec {
                name: "tok".into(),
                from: ResolverExtractSource::Header,
                path: Some("x-token".into()),
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        ..ResolverSpec::default()
    }];
    assert!(matches!(
        cmd_bad_extract.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));
}

#[test]
fn rejects_sensitive_resolver_vars_in_urls_and_allows_non_sensitive_in_url_path_only() {
    let mut m = base_manifest();
    // Note: deserialize via JSON to also confirm `sensitive` defaults to `true` when omitted
    let resolver: ResolverSpec = serde_json::from_value(json!({
        "id": "auth",
        "steps": [
            {
                "id": "exchange",
                "type": "http",
                "url": "https://auth.internal.local/token",
                "method": "POST",
                "body": { "secret": "{{secret:client_secret}}" },
                "extract": [
                    { "name": "access_token", "from": "json", "path": "access_token" },
                    { "name": "org_id", "from": "json", "path": "org_id", "sensitive": false }
                ]
            }
        ],
        "cacheTtlSec": 300,
        "ttlFrom": "expires_in",
        "refreshSkewSec": 30
    }))
    .expect("deserialize resolver");
    assert!(
        resolver.steps[0].extract[0].sensitive,
        "extract.sensitive must default to true"
    );
    assert!(!resolver.steps[0].extract[1].sensitive);

    m.resolvers = vec![resolver];

    // Valid: non-sensitive var in URL path, sensitive var in Authorization header & JSON body
    m.sources = vec![DataSourceSpec {
        id: "org-stats".into(),
        source_type: "http_poll".into(),
        url: "https://api.internal.local/orgs/{{resolver:auth.org_id}}/stats".into(),
        method: "POST".into(),
        headers: HashMap::from([(
            "Authorization".into(),
            "Bearer {{resolver:auth.access_token}}".into(),
        )]),
        body: Some(json!({ "tokenRef": "{{resolver:auth.access_token}}" })),
        invalidate_on: vec![ResolverInvalidationRule {
            resolver_id: "auth".into(),
            statuses: vec![401, 403],
            json_equals: vec![JsonPathEqualsCondition {
                path: "code".into(),
                value: json!(401),
            }],
        }],
        interval_sec: IntervalSpec::Seconds(30),
        topic: "metrics.data".into(),
        ..DataSourceSpec::default()
    }];
    assert!(m.validate().is_ok());

    // Invalid: sensitive var injected into URL query or path
    let mut sens_in_url = m.clone();
    sens_in_url.sources[0].url =
        "https://api.internal.local/stats?token={{resolver:auth.access_token}}".into();
    assert!(matches!(
        sens_in_url.validate(),
        Err(WidgetPkgError::NetworkPermissionDenied(_))
    ));

    // Invalid: sensitive var in http_webhook action URL
    let mut sens_in_action_url = m.clone();
    sens_in_action_url.actions = vec![ActionSpec {
        id: "ping".into(),
        label: "Ping".into(),
        kind: Some("http_webhook".into()),
        url: "https://api.internal.local/ping?t={{resolver:auth.access_token}}".into(),
        method: "POST".into(),
        ..ActionSpec::default()
    }];
    assert!(matches!(
        sens_in_action_url.validate(),
        Err(WidgetPkgError::NetworkPermissionDenied(_))
    ));

    // Invalid: non-sensitive var attempted in URL host/authority
    let mut host_tpl = m.clone();
    host_tpl.sources[0].url = "https://{{resolver:auth.org_id}}.internal.local/stats".into();
    assert!(matches!(
        host_tpl.validate(),
        Err(WidgetPkgError::NetworkPermissionDenied(_))
    ));

    // Runtime defense-in-depth: resolve_source_url_with_vars blocks sensitive=true even if called directly
    let runtime_err = resolve_source_url_with_vars(
        "https://api.internal.local/orgs/{{resolver:auth.access_token}}/stats",
        &m.permissions,
        &m.config_schema,
        &serde_json::Map::new(),
        |_is_step, id, var| {
            if id == "auth" && var == "access_token" {
                Some(("super-secret-jwt".into(), true))
            } else {
                None
            }
        },
    )
    .unwrap_err();
    assert!(matches!(
        runtime_err,
        WidgetPkgError::NetworkPermissionDenied(_)
    ));
}

#[test]
fn enforces_network_and_command_whitelists_inside_resolver_steps() {
    // Undeclared HTTP host in resolver step rejected
    let mut undeclared_host = base_manifest();
    undeclared_host.resolvers = vec![ResolverSpec {
        id: "r1".into(),
        steps: vec![ResolverStepSpec {
            id: "s1".into(),
            step_type: ResolverStepKind::Http,
            url: "https://evil.example.com/token".into(),
            method: "POST".into(),
            extract: vec![ResolverExtractSpec {
                name: "tok".into(),
                from: ResolverExtractSource::Json,
                path: Some("token".into()),
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        ..ResolverSpec::default()
    }];
    assert!(matches!(
        undeclared_host.validate(),
        Err(WidgetPkgError::NetworkPermissionDenied(_))
    ));

    // Cloud metadata IP rejected even if put in permissions
    let mut meta_ip = base_manifest();
    meta_ip.permissions.network.push("169.254.169.254".into());
    meta_ip.resolvers = vec![ResolverSpec {
        id: "r1".into(),
        steps: vec![ResolverStepSpec {
            id: "s1".into(),
            step_type: ResolverStepKind::Http,
            url: "http://169.254.169.254/latest/meta-data/".into(),
            method: "GET".into(),
            ..ResolverStepSpec::default()
        }],
        ..ResolverSpec::default()
    }];
    assert!(matches!(
        meta_ip.validate(),
        Err(WidgetPkgError::BlockedCloudMetadata(_))
    ));

    // Undeclared local_command in resolver step rejected
    let mut undeclared_cmd = base_manifest();
    undeclared_cmd.resolvers = vec![ResolverSpec {
        id: "cli".into(),
        steps: vec![ResolverStepSpec {
            id: "s1".into(),
            step_type: ResolverStepKind::LocalCommand,
            command: Some("aws".into()),
            args: vec!["sts".into(), "get-caller-identity".into()],
            extract: vec![ResolverExtractSpec {
                name: "tok".into(),
                from: ResolverExtractSource::Stdout,
                path: None,
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        ..ResolverSpec::default()
    }];
    assert!(matches!(
        undeclared_cmd.validate(),
        Err(WidgetPkgError::CommandPermissionDenied(_))
    ));

    // Raw shell forbidden in resolver local_command step
    let mut raw_shell = base_manifest();
    raw_shell.permissions.commands.push("bash".into());
    raw_shell.resolvers = vec![ResolverSpec {
        id: "cli".into(),
        steps: vec![ResolverStepSpec {
            id: "s1".into(),
            step_type: ResolverStepKind::LocalCommand,
            command: Some("bash".into()),
            args: vec!["-c".into(), "echo hi".into()],
            ..ResolverStepSpec::default()
        }],
        ..ResolverSpec::default()
    }];
    assert!(matches!(
        raw_shell.validate(),
        Err(WidgetPkgError::ShellCommandForbidden(_))
    ));

    // Declared non-shell local_command passes
    let mut ok_cmd = base_manifest();
    ok_cmd.resolvers = vec![ResolverSpec {
        id: "gh_tok".into(),
        steps: vec![ResolverStepSpec {
            id: "s1".into(),
            step_type: ResolverStepKind::LocalCommand,
            command: Some("gh".into()),
            args: vec!["auth".into(), "token".into()],
            timeout_sec: Some(10),
            extract: vec![ResolverExtractSpec {
                name: "token".into(),
                from: ResolverExtractSource::Stdout,
                path: None,
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        ..ResolverSpec::default()
    }];
    assert!(ok_cmd.validate().is_ok());
}

#[test]
fn detects_cyclic_dependencies_and_undefined_variables_statically() {
    // 1. Two-resolver cycle A -> B -> A
    let mut cyclic = base_manifest();
    cyclic.resolvers = vec![
        ResolverSpec {
            id: "res_a".into(),
            steps: vec![ResolverStepSpec {
                id: "s1".into(),
                step_type: ResolverStepKind::Http,
                url: "https://auth.internal.local/a".into(),
                method: "POST".into(),
                headers: HashMap::from([("X-B".into(), "{{resolver:res_b.vb}}".into())]),
                extract: vec![ResolverExtractSpec {
                    name: "va".into(),
                    from: ResolverExtractSource::Json,
                    path: Some("va".into()),
                    cookie_name: None,
                    sensitive: true,
                }],
                ..ResolverStepSpec::default()
            }],
            ..ResolverSpec::default()
        },
        ResolverSpec {
            id: "res_b".into(),
            steps: vec![ResolverStepSpec {
                id: "s1".into(),
                step_type: ResolverStepKind::Http,
                url: "https://auth.internal.local/b".into(),
                method: "POST".into(),
                headers: HashMap::from([("X-A".into(), "{{resolver:res_a.va}}".into())]),
                extract: vec![ResolverExtractSpec {
                    name: "vb".into(),
                    from: ResolverExtractSource::Json,
                    path: Some("vb".into()),
                    cookie_name: None,
                    sensitive: true,
                }],
                ..ResolverStepSpec::default()
            }],
            ..ResolverSpec::default()
        },
    ];
    let err = cyclic.validate().unwrap_err();
    assert!(
        err.to_string().contains("cyclic"),
        "expected cyclic error, got: {err}"
    );

    // 2. Self-cycle
    let mut self_cycle = base_manifest();
    self_cycle.resolvers = vec![ResolverSpec {
        id: "self_r".into(),
        steps: vec![ResolverStepSpec {
            id: "s1".into(),
            step_type: ResolverStepKind::Http,
            url: "https://auth.internal.local/self".into(),
            method: "POST".into(),
            headers: HashMap::from([("X-Self".into(), "{{resolver:self_r.v}}".into())]),
            extract: vec![ResolverExtractSpec {
                name: "v".into(),
                from: ResolverExtractSource::Json,
                path: Some("v".into()),
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        ..ResolverSpec::default()
    }];
    assert!(self_cycle
        .validate()
        .unwrap_err()
        .to_string()
        .contains("cyclic"));

    // 3. Forward step reference (step 1 referencing step 2) rejected
    let mut forward_step = base_manifest();
    forward_step.resolvers = vec![ResolverSpec {
        id: "two".into(),
        steps: vec![
            ResolverStepSpec {
                id: "first".into(),
                step_type: ResolverStepKind::Http,
                url: "https://auth.internal.local/1".into(),
                method: "POST".into(),
                headers: HashMap::from([("X-CSRF".into(), "{{step.second.csrf}}".into())]),
                extract: vec![],
                ..ResolverStepSpec::default()
            },
            ResolverStepSpec {
                id: "second".into(),
                step_type: ResolverStepKind::Http,
                url: "https://auth.internal.local/2".into(),
                method: "GET".into(),
                extract: vec![ResolverExtractSpec {
                    name: "csrf".into(),
                    from: ResolverExtractSource::Header,
                    path: Some("x-csrf".into()),
                    cookie_name: None,
                    sensitive: true,
                }],
                ..ResolverStepSpec::default()
            },
        ],
        ..ResolverSpec::default()
    }];
    assert!(matches!(
        forward_step.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    // 4. Undefined resolver variable in source header rejected
    let mut undef_var = base_manifest();
    undef_var.sources = vec![DataSourceSpec {
        id: "poll".into(),
        source_type: "http_poll".into(),
        url: "https://api.internal.local/data".into(),
        method: "GET".into(),
        headers: HashMap::from([(
            "Authorization".into(),
            "Bearer {{resolver:missing.tok}}".into(),
        )]),
        interval_sec: IntervalSpec::Seconds(30),
        topic: "metrics.data".into(),
        ..DataSourceSpec::default()
    }];
    assert!(matches!(
        undef_var.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    // 5. Undefined resolver in invalidateOn rejected
    let mut undef_inval = base_manifest();
    undef_inval.sources = vec![DataSourceSpec {
        id: "poll".into(),
        source_type: "http_poll".into(),
        url: "https://api.internal.local/data".into(),
        method: "GET".into(),
        invalidate_on: vec![ResolverInvalidationRule {
            resolver_id: "ghost".into(),
            statuses: vec![401],
            json_equals: vec![],
        }],
        interval_sec: IntervalSpec::Seconds(30),
        topic: "metrics.data".into(),
        ..DataSourceSpec::default()
    }];
    assert!(matches!(
        undef_inval.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));
}

#[test]
fn validates_live_proposal_with_resolvers_and_blocks_pending_approval_escalation() {
    let proposal = ArtifactLiveProposal {
        topics: vec!["metrics.live".into()],
        permissions: WidgetPermissions {
            network: vec!["auth.internal.local".into(), "api.internal.local".into()],
            commands: vec![],
            resolvers: vec![],
        },
        resolvers: vec![ResolverSpec {
            id: "sess".into(),
            label: Some("Session Exchange".into()),
            steps: vec![ResolverStepSpec {
                id: "login".into(),
                step_type: ResolverStepKind::Http,
                url: "https://auth.internal.local/session".into(),
                method: "POST".into(),
                body: Some(json!({ "key": "{{secret:demo_key}}" })),
                extract: vec![ResolverExtractSpec {
                    name: "token".into(),
                    from: ResolverExtractSource::Json,
                    path: Some("token".into()),
                    cookie_name: None,
                    sensitive: true,
                }],
                ..ResolverStepSpec::default()
            }],
            cache_ttl_sec: Some(120),
            ..ResolverSpec::default()
        }],
        sources: vec![DataSourceSpec {
            id: "query".into(),
            source_type: "http_poll".into(),
            url: "https://api.internal.local/query".into(),
            method: "POST".into(),
            headers: HashMap::from([(
                "Authorization".into(),
                "Bearer {{resolver:sess.token}}".into(),
            )]),
            body: Some(json!({ "window": "1h" })),
            invalidate_on: vec![ResolverInvalidationRule {
                resolver_id: "sess".into(),
                statuses: vec![401],
                json_equals: vec![],
            }],
            interval_sec: IntervalSpec::Seconds(30),
            topic: "metrics.live".into(),
            ..DataSourceSpec::default()
        }],
        ..ArtifactLiveProposal::default()
    };

    assert!(proposal.validate(&json!({})).is_ok());

    // PendingApproval artifact must keep top-level resolvers/permissions empty until user approves
    let mut pending = base_manifest();
    pending.permissions = proposal.permissions.clone();
    pending.sources.clear();
    pending.resolvers = proposal.resolvers.clone();
    pending.artifact = Some(WidgetArtifactMeta {
        kind: WidgetArtifactKind::Rich,
        source_session_id: Some("acp-1".into()),
        artifact_id: "ops-monitor".into(),
        version: 1,
        source_url: None,
        source_path: None,
        source_mtime_ms: None,
        source_hash: None,
        source_managed: None,
        live_proposal: Some(proposal),
        live_status: ArtifactLiveStatus::PendingApproval,
        archived_at: None,
        archived_from_canvas_id: None,
        schedule_id: None,
        series_key: None,
    });
    assert!(matches!(
        pending.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    pending.permissions = WidgetPermissions::default();
    assert!(matches!(
        pending.validate(),
        Err(WidgetPkgError::NetworkPermissionDenied(_))
    ));

    pending.resolvers.clear();
    assert!(pending.validate().is_ok());
}

#[test]
fn parses_resolver_and_step_tokens_and_json_paths() {
    let tokens = parse_template_tokens("Bearer {{resolver:auth.token}} / {{step.csrf_step.csrf}}")
        .expect("parse tokens");
    assert_eq!(
        tokens,
        vec![
            TemplateToken::Literal("Bearer ".into()),
            TemplateToken::Resolver {
                resolver_id: "auth".into(),
                var_name: "token".into(),
            },
            TemplateToken::Literal(" / ".into()),
            TemplateToken::Step {
                step_id: "csrf_step".into(),
                var_name: "csrf".into(),
            },
        ]
    );

    let sample = json!({
        "code": 401,
        "data": { "items": [ { "id": "item-9" } ] }
    });
    assert_eq!(lookup_json_path(&sample, "code"), Some(&json!(401)));
    assert_eq!(
        lookup_json_path(&sample, "$.data.items[0].id"),
        Some(&json!("item-9"))
    );
    assert_eq!(
        lookup_json_path(&sample, "data.items.0.id"),
        Some(&json!("item-9"))
    );
    assert_eq!(lookup_json_path(&sample, "data.__proto__"), None);
}
