mod common;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use common::{mark_widget_visible, sample_widget_manifest};
use core_bus::{bind_local_listener, BusError, EventBus, MemorySecretResolver, NetworkProxy};
use hub_store::StateStore;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::time::{timeout, Duration};
use tracing_subscriber::fmt::MakeWriter;
use widget_pkg::{
    ActionSpec, DataSourceSpec, HttpContentType, IntervalSpec, JsonPathEqualsCondition,
    ResolverExtractSource, ResolverExtractSpec, ResolverInvalidationRule, ResolverSpec,
    ResolverStepKind, ResolverStepSpec, WidgetManifest, WidgetPackage,
};

#[derive(Clone, Default)]
struct LogCaptureBuffer {
    buf: Arc<Mutex<Vec<u8>>>,
}

impl LogCaptureBuffer {
    fn snapshot(&self) -> String {
        let guard = self.buf.lock().expect("log buffer lock");
        String::from_utf8_lossy(&guard).to_string()
    }
}

struct SharedBufWriter(Arc<Mutex<Vec<u8>>>);

impl Write for SharedBufWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let mut guard = self.0.lock().expect("log writer lock");
        guard.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for LogCaptureBuffer {
    type Writer = SharedBufWriter;
    fn make_writer(&'a self) -> Self::Writer {
        SharedBufWriter(Arc::clone(&self.buf))
    }
}

fn make_bus() -> (StateStore, Arc<MemorySecretResolver>, EventBus) {
    let store = StateStore::open_in_memory().expect("open in-memory store");
    let secrets = Arc::new(MemorySecretResolver::default());
    let proxy = NetworkProxy::new(secrets.clone()).expect("create proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, secrets, bus)
}

fn make_pkg(manifest: WidgetManifest) -> WidgetPackage {
    WidgetPackage {
        manifest,
        logic_js: Some("export function onEvent(e) { return e.payload; }".into()),
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

/// Mode 1: POST + JSON Body polling query (with {{config:...}} and {{secret:...}} injection),
/// plus Form and Raw contentType verification.
#[tokio::test]
async fn mode1_http_poll_post_json_form_and_raw_bodies_with_config_and_secrets() {
    let observed_json = Arc::new(Mutex::new(None::<(String, Value)>));
    let observed_form = Arc::new(Mutex::new(None::<(String, String)>));
    let observed_raw = Arc::new(Mutex::new(None::<(String, String)>));

    let obs_json_cl = Arc::clone(&observed_json);
    let obs_form_cl = Arc::clone(&observed_form);
    let obs_raw_cl = Arc::clone(&observed_raw);

    let app = Router::new()
        .route(
            "/query",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let obs = Arc::clone(&obs_json_cl);
                async move {
                    let ct = headers
                        .get("content-type")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    *obs.lock().expect("lock") = Some((ct, body.clone()));
                    Json(json!({
                        "status": "ok",
                        "tenant": body["filter"]["tenant"],
                        "authenticated": body["credentials"]["apiKey"] == "VAULT_QUERY_SECRET_1111"
                            && headers.get("authorization").and_then(|v| v.to_str().ok())
                                == Some("Bearer VAULT_QUERY_SECRET_1111"),
                        "total": 42
                    }))
                }
            }),
        )
        .route(
            "/form-query",
            post(move |headers: HeaderMap, body: Bytes| {
                let obs = Arc::clone(&obs_form_cl);
                async move {
                    let ct = headers
                        .get("content-type")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    let raw_str = String::from_utf8_lossy(&body).to_string();
                    *obs.lock().expect("lock") = Some((ct, raw_str.clone()));
                    Json(json!({ "formReceived": true, "len": raw_str.len() }))
                }
            }),
        )
        .route(
            "/raw-query",
            post(move |headers: HeaderMap, body: Bytes| {
                let obs = Arc::clone(&obs_raw_cl);
                async move {
                    let ct = headers
                        .get("content-type")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    let raw_str = String::from_utf8_lossy(&body).to_string();
                    *obs.lock().expect("lock") = Some((ct, raw_str.clone()));
                    Json(json!({ "rawReceived": raw_str.contains("tenant(id: \"acme\")") }))
                }
            }),
        );

    let (listener, addr) = bind_local_listener(0).await.expect("bind mock");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (store, secrets, bus) = make_bus();
    secrets.set("ops_api_key", "VAULT_QUERY_SECRET_1111");

    let mut manifest = sample_widget_manifest("com.pulsehub.mode1", "Mode 1 Query");
    manifest.permissions.network = vec![addr.to_string()];
    manifest.config_schema = json!({
        "type": "object",
        "properties": {
            "tenant": { "type": "string", "default": "acme" },
            "apiKey": { "type": "string", "format": "secret", "default": "ops_api_key" }
        }
    });
    manifest.topics = vec!["ops.json".into(), "ops.form".into(), "ops.raw".into()];
    manifest.sources = vec![
        DataSourceSpec {
            id: "json-post".into(),
            source_type: "http_poll".into(),
            url: format!("http://{addr}/query"),
            method: "POST".into(),
            content_type: Some(HttpContentType::Json),
            headers: HashMap::from([("Authorization".into(), "Bearer {{config:apiKey}}".into())]),
            body: Some(json!({
                "filter": { "tenant": "{{config:tenant}}", "status": ["open", "pending"] },
                "credentials": { "apiKey": "{{secret:ops_api_key}}" }
            })),
            interval_sec: IntervalSpec::Seconds(30),
            topic: "ops.json".into(),
            ..DataSourceSpec::default()
        },
        DataSourceSpec {
            id: "form-post".into(),
            source_type: "http_poll".into(),
            url: format!("http://{addr}/form-query"),
            method: "POST".into(),
            content_type: Some(HttpContentType::Form),
            body: Some(json!({
                "tenant": "{{config:tenant}}",
                "secret": "{{secret:ops_api_key}}"
            })),
            interval_sec: IntervalSpec::Seconds(30),
            topic: "ops.form".into(),
            ..DataSourceSpec::default()
        },
        DataSourceSpec {
            id: "raw-post".into(),
            source_type: "http_poll".into(),
            url: format!("http://{addr}/raw-query"),
            method: "POST".into(),
            content_type: Some(HttpContentType::Raw),
            body: Some(json!(
                "query {\n  tenant(id: \"{{config:tenant}}\") { ok }\n}"
            )),
            interval_sec: IntervalSpec::Seconds(30),
            topic: "ops.raw".into(),
            ..DataSourceSpec::default()
        },
    ];

    let pkg = make_pkg(manifest);
    store
        .upsert_widget(&pkg, EventBus::now_ms())
        .expect("upsert");
    mark_widget_visible(&store, &pkg.manifest.id);

    let mut rx = bus.subscribe();
    bus.schedule_widget_sources(&pkg).expect("schedule");

    let mut seen: HashMap<String, Value> = HashMap::new();
    timeout(Duration::from_secs(5), async {
        while seen.len() < 3 {
            let evt = rx.recv().await.expect("bus evt");
            if evt.topic.starts_with("ops.") {
                seen.insert(evt.topic, evt.payload);
            }
        }
    })
    .await
    .expect("receive all 3 mode 1 events");

    assert_eq!(seen["ops.json"]["authenticated"], json!(true));
    assert_eq!(seen["ops.json"]["tenant"], json!("acme"));
    assert_eq!(seen["ops.json"]["total"], json!(42));
    assert_eq!(seen["ops.form"]["formReceived"], json!(true));
    assert_eq!(seen["ops.raw"]["rawReceived"], json!(true));

    let (json_ct, json_body) = observed_json
        .lock()
        .expect("lock")
        .clone()
        .expect("json obs");
    assert!(json_ct.contains("application/json"));
    assert_eq!(json_body["filter"]["tenant"], json!("acme"));
    assert_eq!(
        json_body["credentials"]["apiKey"],
        json!("VAULT_QUERY_SECRET_1111")
    );

    let (form_ct, form_body) = observed_form
        .lock()
        .expect("lock")
        .clone()
        .expect("form obs");
    assert!(form_ct.contains("application/x-www-form-urlencoded"));
    assert!(form_body.contains("tenant=acme"));
    assert!(form_body.contains("secret=VAULT_QUERY_SECRET_1111"));

    let (raw_ct, raw_body) = observed_raw.lock().expect("lock").clone().expect("raw obs");
    assert!(raw_ct.contains("text/plain"));
    assert!(raw_body.contains("tenant(id: \"acme\")"));

    bus.stop_widget_sources(&pkg.manifest.id);
    server.abort();
}

/// Mode 2: Single-step POST token exchange + in-memory cache + 3 concurrent sources single-flight
/// (only 1 resolver execution!) + HTTP 401 invalidateOn single-retry recovery + max-1-retry bound.
#[tokio::test]
async fn mode2_single_flight_cache_and_401_invalidate_on_single_retry() {
    #[derive(Clone)]
    struct AuthMockState {
        token_hits: Arc<AtomicUsize>,
        data_hits: Arc<AtomicUsize>,
        active_generation: Arc<AtomicUsize>,
        always_401: Arc<AtomicBool>,
    }

    let state = AuthMockState {
        token_hits: Arc::new(AtomicUsize::new(0)),
        data_hits: Arc::new(AtomicUsize::new(0)),
        active_generation: Arc::new(AtomicUsize::new(1)),
        always_401: Arc::new(AtomicBool::new(false)),
    };

    let app = Router::new()
        .route(
            "/auth/token",
            post(
                |State(st): State<AuthMockState>, Json(body): Json<Value>| async move {
                    // Delay so 3 concurrent callers overlap inside the single-flight lock.
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    if body["clientSecret"] != "OAUTH_CLIENT_SECRET_2222" {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": "bad secret" })),
                        )
                            .into_response();
                    }
                    let hit = st.token_hits.fetch_add(1, Ordering::SeqCst) + 1;
                    let gen = st.active_generation.load(Ordering::SeqCst);
                    let token = format!("ACCESS_TOKEN_GEN_{gen}_HIT_{hit}");
                    (
                        StatusCode::OK,
                        Json(json!({
                            "access_token": token,
                            "expires_in": 300
                        })),
                    )
                        .into_response()
                },
            ),
        )
        .route(
            "/api/{kind}",
            get(
                |State(st): State<AuthMockState>,
                 axum::extract::Path(kind): axum::extract::Path<String>,
                 headers: HeaderMap| async move {
                    st.data_hits.fetch_add(1, Ordering::SeqCst);
                    if st.always_401.load(Ordering::SeqCst) {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": "expired" })),
                        )
                            .into_response();
                    }
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default();
                    let expected_prefix = format!(
                        "Bearer ACCESS_TOKEN_GEN_{}_",
                        st.active_generation.load(Ordering::SeqCst)
                    );
                    if !auth.starts_with(&expected_prefix) {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": "stale token" })),
                        )
                            .into_response();
                    }
                    (
                        StatusCode::OK,
                        Json(json!({
                            "kind": kind,
                            "gen": st.active_generation.load(Ordering::SeqCst),
                            "ok": true
                        })),
                    )
                        .into_response()
                },
            ),
        )
        .with_state(state.clone());

    let (listener, addr) = bind_local_listener(0).await.expect("bind mock");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (store, secrets, bus) = make_bus();
    secrets.set("oauth_secret", "OAUTH_CLIENT_SECRET_2222");

    let mut manifest = sample_widget_manifest("com.pulsehub.mode2", "Mode 2 Single-Flight");
    manifest.permissions.network = vec![addr.to_string()];
    manifest.resolvers = vec![ResolverSpec {
        id: "oauth".into(),
        label: Some("OAuth Token".into()),
        steps: vec![ResolverStepSpec {
            id: "exchange".into(),
            step_type: ResolverStepKind::Http,
            url: format!("http://{addr}/auth/token"),
            method: "POST".into(),
            body: Some(json!({ "clientSecret": "{{secret:oauth_secret}}" })),
            extract: vec![ResolverExtractSpec {
                name: "token".into(),
                from: ResolverExtractSource::Json,
                path: Some("access_token".into()),
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        cache_ttl_sec: Some(300),
        ttl_from: Some("expires_in".into()),
        refresh_skew_sec: Some(15),
        failure_threshold: Some(2),
    }];

    let make_src = |id: &str, kind: &str, topic: &str| DataSourceSpec {
        id: id.into(),
        source_type: "http_poll".into(),
        url: format!("http://{addr}/api/{kind}"),
        method: "GET".into(),
        headers: HashMap::from([(
            "Authorization".into(),
            "Bearer {{resolver:oauth.token}}".into(),
        )]),
        invalidate_on: vec![ResolverInvalidationRule {
            resolver_id: "oauth".into(),
            statuses: vec![401],
            json_equals: vec![],
        }],
        interval_sec: IntervalSpec::Seconds(60),
        topic: topic.into(),
        ..DataSourceSpec::default()
    };

    manifest.topics = vec!["sf.a".into(), "sf.b".into(), "sf.c".into()];
    manifest.sources = vec![
        make_src("s1", "orders", "sf.a"),
        make_src("s2", "users", "sf.b"),
        make_src("s3", "alerts", "sf.c"),
    ];

    let pkg = make_pkg(manifest);
    store
        .upsert_widget(&pkg, EventBus::now_ms())
        .expect("upsert");
    mark_widget_visible(&store, &pkg.manifest.id);

    let mut rx = bus.subscribe();
    bus.schedule_widget_sources(&pkg)
        .expect("schedule 3 concurrent sources");

    let mut first_batch = HashMap::new();
    timeout(Duration::from_secs(5), async {
        while first_batch.len() < 3 {
            let evt = rx.recv().await.expect("evt");
            if evt.topic.starts_with("sf.") {
                first_batch.insert(evt.topic, evt.payload);
            }
        }
    })
    .await
    .expect("all 3 concurrent sources should succeed");

    assert_eq!(
        state.token_hits.load(Ordering::SeqCst),
        1,
        "single-flight lock must deduplicate 3 concurrent sources into exactly 1 resolver run"
    );
    assert_eq!(first_batch["sf.a"]["gen"], json!(1));
    assert_eq!(first_batch["sf.b"]["gen"], json!(1));
    assert_eq!(first_batch["sf.c"]["gen"], json!(1));

    // Expire gen 1 token on the server -> server expects gen 2 (returns 401 for gen 1)
    state.active_generation.store(2, Ordering::SeqCst);

    let (status, payload) = bus
        .execute_http_with_resolvers(
            &pkg.manifest.id,
            &pkg.manifest.sources[0].url,
            "GET",
            &pkg.manifest.sources[0].headers,
            None,
            HttpContentType::Json,
            &pkg.manifest.sources[0].invalidate_on,
            &pkg.manifest.resolvers,
            &pkg.manifest.permissions,
            &pkg.manifest.config_schema,
            &serde_json::Map::new(),
            &["OAUTH_CLIENT_SECRET_2222".into()],
        )
        .await
        .expect("401 invalidateOn should refresh once and succeed");

    assert_eq!(status, 200);
    assert_eq!(payload["gen"], json!(2));
    assert_eq!(
        state.token_hits.load(Ordering::SeqCst),
        2,
        "401 invalidation must trigger exactly 1 resolver refresh"
    );

    // Verify bounded single retry: if server keeps returning 401, abort after 1 retry (no infinite loop)
    state.always_401.store(true, Ordering::SeqCst);
    let before_data_hits = state.data_hits.load(Ordering::SeqCst);
    let err = bus
        .execute_http_with_resolvers(
            &pkg.manifest.id,
            &pkg.manifest.sources[0].url,
            "GET",
            &pkg.manifest.sources[0].headers,
            None,
            HttpContentType::Json,
            &pkg.manifest.sources[0].invalidate_on,
            &pkg.manifest.resolvers,
            &pkg.manifest.permissions,
            &pkg.manifest.config_schema,
            &serde_json::Map::new(),
            &["OAUTH_CLIENT_SECRET_2222".into()],
        )
        .await
        .unwrap_err();
    assert!(matches!(err, BusError::HttpStatus { status: 401, .. }));
    assert_eq!(
        state.data_hits.load(Ordering::SeqCst) - before_data_hits,
        2,
        "downstream request must execute at most twice (initial + 1 retry)"
    );
    assert_eq!(
        state.token_hits.load(Ordering::SeqCst),
        3,
        "resolver must refresh at most once per failing downstream call"
    );

    bus.stop_widget_sources(&pkg.manifest.id);
    server.abort();
}

/// Mode 3: Two-step dependency resolver (Step 1 GET CSRF header + Set-Cookie session -> Step 2 POST
/// using {{step.init.csrf}} and {{step.init.session_cookie}}) + HTTP 200 business error code == 401
/// matching invalidateOn.jsonEquals triggers refresh & retry. Also covers http_webhook action reuse.
#[tokio::test]
async fn mode3_two_step_csrf_cookie_resolver_and_http_200_business_code_invalidation() {
    #[derive(Clone)]
    struct TwoStepState {
        init_hits: Arc<AtomicUsize>,
        login_hits: Arc<AtomicUsize>,
        valid_session_ver: Arc<AtomicUsize>,
    }

    let st = TwoStepState {
        init_hits: Arc::new(AtomicUsize::new(0)),
        login_hits: Arc::new(AtomicUsize::new(0)),
        valid_session_ver: Arc::new(AtomicUsize::new(1)),
    };

    let app = Router::new()
        .route(
            "/auth/init",
            get(|State(st): State<TwoStepState>| async move {
                let n = st.init_hits.fetch_add(1, Ordering::SeqCst) + 1;
                let mut headers = HeaderMap::new();
                headers.insert(
                    "x-csrf-token",
                    HeaderValue::from_str(&format!("CSRF_TOKEN_V{n}")).expect("hdr"),
                );
                headers.append(
                    "set-cookie",
                    HeaderValue::from_str(&format!("sid=SID_COOKIE_V{n}; Path=/; HttpOnly"))
                        .expect("cookie1"),
                );
                headers.append("set-cookie", HeaderValue::from_static("locale=en; Path=/"));
                (StatusCode::OK, headers, Json(json!({ "ready": true })))
            }),
        )
        .route(
            "/auth/login",
            post(
                |State(st): State<TwoStepState>, headers: HeaderMap, body: Bytes| async move {
                    let csrf = headers
                        .get("x-csrf-token")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default();
                    let cookie = headers
                        .get("cookie")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default();
                    let form = String::from_utf8_lossy(&body);
                    let ver = st.login_hits.fetch_add(1, Ordering::SeqCst) + 1;

                    if csrf != format!("CSRF_TOKEN_V{ver}")
                        || cookie != format!("sid=SID_COOKIE_V{ver}; locale=en")
                        || !form.contains("password=LOGIN_PASS_3333")
                    {
                        return (
                            StatusCode::FORBIDDEN,
                            Json(json!({ "error": "invalid csrf/cookie/form" })),
                        )
                            .into_response();
                    }
                    (
                        StatusCode::OK,
                        Json(json!({
                            "data": {
                                "sessionToken": format!("SESSION_JWT_V{ver}"),
                                "orgId": "org-alpha",
                                "ttl": 180
                            }
                        })),
                    )
                        .into_response()
                },
            ),
        )
        .route(
            "/orgs/{org_id}/summary",
            post(
                |State(st): State<TwoStepState>,
                 axum::extract::Path(org_id): axum::extract::Path<String>,
                 headers: HeaderMap,
                 Json(body): Json<Value>| async move {
                    let expected = format!(
                        "Bearer SESSION_JWT_V{}",
                        st.valid_session_ver.load(Ordering::SeqCst)
                    );
                    let got = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default();
                    if got != expected {
                        // HTTP 200 with business error code 401 (common in enterprise APIs)
                        return (
                            StatusCode::OK,
                            Json(json!({ "code": 401, "message": "session expired" })),
                        );
                    }
                    (
                        StatusCode::OK,
                        Json(json!({
                            "code": 0,
                            "orgId": org_id,
                            "window": body["window"],
                            "sessionVer": st.valid_session_ver.load(Ordering::SeqCst)
                        })),
                    )
                },
            ),
        )
        .with_state(st.clone());

    let (listener, addr) = bind_local_listener(0).await.expect("bind mock");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (store, secrets, bus) = make_bus();
    secrets.set("login_pass", "LOGIN_PASS_3333");

    let mut manifest = sample_widget_manifest("com.pulsehub.mode3", "Mode 3 Two-Step");
    manifest.permissions.network = vec![addr.to_string()];
    manifest.resolvers = vec![ResolverSpec {
        id: "portal_session".into(),
        label: Some("Portal Session".into()),
        steps: vec![
            ResolverStepSpec {
                id: "init".into(),
                step_type: ResolverStepKind::Http,
                url: format!("http://{addr}/auth/init"),
                method: "GET".into(),
                extract: vec![
                    ResolverExtractSpec {
                        name: "csrf".into(),
                        from: ResolverExtractSource::Header,
                        path: Some("x-csrf-token".into()),
                        cookie_name: None,
                        sensitive: true,
                    },
                    ResolverExtractSpec {
                        name: "session_cookie".into(),
                        from: ResolverExtractSource::Cookie,
                        path: None,
                        cookie_name: None, // whole session cookie string
                        sensitive: true,
                    },
                ],
                ..ResolverStepSpec::default()
            },
            ResolverStepSpec {
                id: "login".into(),
                step_type: ResolverStepKind::Http,
                url: format!("http://{addr}/auth/login"),
                method: "POST".into(),
                content_type: Some(HttpContentType::Form),
                headers: HashMap::from([
                    ("X-CSRF-Token".into(), "{{step.init.csrf}}".into()),
                    ("Cookie".into(), "{{step.init.session_cookie}}".into()),
                ]),
                body: Some(json!({
                    "username": "ops-bot",
                    "password": "{{secret:login_pass}}"
                })),
                extract: vec![
                    ResolverExtractSpec {
                        name: "token".into(),
                        from: ResolverExtractSource::Json,
                        path: Some("data.sessionToken".into()),
                        cookie_name: None,
                        sensitive: true,
                    },
                    ResolverExtractSpec {
                        name: "org_id".into(),
                        from: ResolverExtractSource::Json,
                        path: Some("data.orgId".into()),
                        cookie_name: None,
                        sensitive: false,
                    },
                ],
                ttl_from: Some("data.ttl".into()),
                ..ResolverStepSpec::default()
            },
        ],
        cache_ttl_sec: Some(300),
        ..ResolverSpec::default()
    }];

    manifest.topics = vec!["portal.summary".into()];
    manifest.sources = vec![DataSourceSpec {
        id: "summary".into(),
        source_type: "http_poll".into(),
        url: format!("http://{addr}/orgs/{{{{resolver:portal_session.org_id}}}}/summary"),
        method: "POST".into(),
        headers: HashMap::from([(
            "Authorization".into(),
            "Bearer {{resolver:portal_session.token}}".into(),
        )]),
        body: Some(json!({ "window": "24h" })),
        invalidate_on: vec![ResolverInvalidationRule {
            resolver_id: "portal_session".into(),
            statuses: vec![401],
            json_equals: vec![JsonPathEqualsCondition {
                path: "code".into(),
                value: json!(401),
            }],
        }],
        interval_sec: IntervalSpec::Seconds(60),
        topic: "portal.summary".into(),
        ..DataSourceSpec::default()
    }];
    manifest.actions = vec![ActionSpec {
        id: "manual-check".into(),
        label: "Check Now".into(),
        kind: Some("http_webhook".into()),
        url: format!("http://{addr}/orgs/{{{{resolver:portal_session.org_id}}}}/summary"),
        method: "POST".into(),
        headers: HashMap::from([(
            "Authorization".into(),
            "Bearer {{resolver:portal_session.token}}".into(),
        )]),
        body: Some(json!({ "window": "1h" })),
        invalidate_on: vec![ResolverInvalidationRule {
            resolver_id: "portal_session".into(),
            statuses: vec![],
            json_equals: vec![JsonPathEqualsCondition {
                path: "code".into(),
                value: json!(401),
            }],
        }],
        requires_confirm: false,
        ..ActionSpec::default()
    }];

    let pkg = make_pkg(manifest);
    store
        .upsert_widget(&pkg, EventBus::now_ms())
        .expect("upsert");

    // Initial run -> resolves step 1 (CSRF + Cookie) -> step 2 (login) -> downstream POST
    let (status1, body1) = bus
        .execute_http_with_resolvers(
            &pkg.manifest.id,
            &pkg.manifest.sources[0].url,
            "POST",
            &pkg.manifest.sources[0].headers,
            pkg.manifest.sources[0].body.as_ref(),
            HttpContentType::Json,
            &pkg.manifest.sources[0].invalidate_on,
            &pkg.manifest.resolvers,
            &pkg.manifest.permissions,
            &pkg.manifest.config_schema,
            &serde_json::Map::new(),
            &["LOGIN_PASS_3333".into()],
        )
        .await
        .expect("initial 2-step flow succeeds");
    assert_eq!(status1, 200);
    assert_eq!(body1["code"], json!(0));
    assert_eq!(body1["orgId"], json!("org-alpha"));
    assert_eq!(body1["sessionVer"], json!(1));
    assert_eq!(st.init_hits.load(Ordering::SeqCst), 1);
    assert_eq!(st.login_hits.load(Ordering::SeqCst), 1);

    // Server invalidates v1 session -> returns HTTP 200 { "code": 401 } for v1
    st.valid_session_ver.store(2, Ordering::SeqCst);

    // Execute via http_webhook action -> hits HTTP 200 code == 401 -> refreshes 2-step resolver -> retries once -> succeeds!
    let action_res = bus
        .execute_widget_action(&pkg.manifest.id, "manual-check", true)
        .await
        .expect("action with jsonEquals invalidateOn should recover automatically");
    assert!(action_res.ok);
    assert_eq!(action_res.response["code"], json!(0));
    assert_eq!(action_res.response["sessionVer"], json!(2));
    assert_eq!(action_res.response["window"], json!("1h"));
    assert_eq!(st.init_hits.load(Ordering::SeqCst), 2);
    assert_eq!(st.login_hits.load(Ordering::SeqCst), 2);

    bus.stop_widget_sources(&pkg.manifest.id);
    server.abort();
}

/// Mode 4: Consecutive failure circuit breaker (default 2 failures pauses resolver and stops
/// hammering endpoint; recovers after secret update or manual reset) + zero sensitive plaintext
/// leakage in Event Bus payloads, tracing logs, and SQLite.
#[tokio::test]
async fn mode4_circuit_breaker_recovery_and_zero_sensitive_leakage() {
    #[derive(Clone)]
    struct BreakerState {
        auth_hits: Arc<AtomicUsize>,
        should_fail: Arc<AtomicBool>,
    }

    const SENSITIVE_VAULT_SECRET: &str = "VAULT_CREDENTIAL_XYZ_7777";
    const SENSITIVE_RESOLVED_TOKEN: &str = "TOPSECRET_SESSION_TOKEN_9999";

    let st = BreakerState {
        auth_hits: Arc::new(AtomicUsize::new(0)),
        should_fail: Arc::new(AtomicBool::new(true)),
    };

    let app = Router::new()
        .route(
            "/auth/exchange",
            post(
                |State(st): State<BreakerState>, Json(body): Json<Value>| async move {
                    st.auth_hits.fetch_add(1, Ordering::SeqCst);
                    if st.should_fail.load(Ordering::SeqCst) {
                        // Intentionally echo credential in error response to verify proxy redaction!
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({
                                "error": format!("rejected credential {}", body["secret"])
                            })),
                        )
                            .into_response();
                    }
                    (
                        StatusCode::OK,
                        Json(json!({ "token": SENSITIVE_RESOLVED_TOKEN })),
                    )
                        .into_response()
                },
            ),
        )
        .route(
            "/data/echo",
            get(|headers: HeaderMap| async move {
                let auth = headers
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default()
                    .to_string();
                // Intentionally echo Authorization value back in response body to prove Event Bus scrubbing!
                Json(json!({
                    "status": "ok",
                    "metrics": 7,
                    "debugEcho": auth
                }))
            }),
        )
        .with_state(st.clone());

    let (listener, addr) = bind_local_listener(0).await.expect("bind mock");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let log_buf = LogCaptureBuffer::default();
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_max_level(tracing::Level::DEBUG)
        .with_writer(log_buf.clone())
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);

    let (store, secrets, bus) = make_bus();
    secrets.set("portal_secret", SENSITIVE_VAULT_SECRET);

    let mut manifest = sample_widget_manifest("com.pulsehub.mode4", "Mode 4 Circuit Breaker");
    manifest.permissions.network = vec![addr.to_string()];
    manifest.resolvers = vec![ResolverSpec {
        id: "auth".into(),
        label: Some("Auth Exchange".into()),
        steps: vec![ResolverStepSpec {
            id: "login".into(),
            step_type: ResolverStepKind::Http,
            url: format!("http://{addr}/auth/exchange"),
            method: "POST".into(),
            body: Some(json!({ "secret": "{{secret:portal_secret}}" })),
            extract: vec![ResolverExtractSpec {
                name: "token".into(),
                from: ResolverExtractSource::Json,
                path: Some("token".into()),
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        cache_ttl_sec: Some(300),
        failure_threshold: None, // default = 2
        ..ResolverSpec::default()
    }];
    manifest.topics = vec!["breaker.data".into()];
    manifest.sources = vec![DataSourceSpec {
        id: "echo-poll".into(),
        source_type: "http_poll".into(),
        url: format!("http://{addr}/data/echo"),
        method: "GET".into(),
        headers: HashMap::from([(
            "Authorization".into(),
            "Bearer {{resolver:auth.token}}".into(),
        )]),
        interval_sec: IntervalSpec::Seconds(1),
        topic: "breaker.data".into(),
        ..DataSourceSpec::default()
    }];

    let pkg = make_pkg(manifest);
    store
        .upsert_widget(&pkg, EventBus::now_ms())
        .expect("upsert");
    mark_widget_visible(&store, &pkg.manifest.id);

    let known_secrets = vec![SENSITIVE_VAULT_SECRET.to_string()];

    // Failure #1 -> ResolverFailed, circuit still closed
    let err1 = bus
        .execute_http_with_resolvers(
            &pkg.manifest.id,
            &pkg.manifest.sources[0].url,
            "GET",
            &pkg.manifest.sources[0].headers,
            None,
            HttpContentType::Json,
            &[],
            &pkg.manifest.resolvers,
            &pkg.manifest.permissions,
            &pkg.manifest.config_schema,
            &serde_json::Map::new(),
            &known_secrets,
        )
        .await
        .unwrap_err();
    assert!(matches!(err1, BusError::ResolverFailed { .. }));
    assert!(!err1.to_string().contains(SENSITIVE_VAULT_SECRET));
    assert!(
        !bus.resolver_status(&pkg.manifest.id, "auth", None)
            .circuit_open
    );
    assert_eq!(st.auth_hits.load(Ordering::SeqCst), 1);

    // Failure #2 -> reaches default threshold 2 -> circuit opens!
    let err2 = bus
        .execute_http_with_resolvers(
            &pkg.manifest.id,
            &pkg.manifest.sources[0].url,
            "GET",
            &pkg.manifest.sources[0].headers,
            None,
            HttpContentType::Json,
            &[],
            &pkg.manifest.resolvers,
            &pkg.manifest.permissions,
            &pkg.manifest.config_schema,
            &serde_json::Map::new(),
            &known_secrets,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err2,
        BusError::ResolverCircuitOpen { failures: 2, .. }
    ));
    assert!(!err2.to_string().contains(SENSITIVE_VAULT_SECRET));
    assert!(
        bus.resolver_status(&pkg.manifest.id, "auth", None)
            .circuit_open
    );
    assert_eq!(st.auth_hits.load(Ordering::SeqCst), 2);

    // Attempt #3 while circuit is open -> MUST NOT hit the mock server!
    let err3 = bus
        .execute_http_with_resolvers(
            &pkg.manifest.id,
            &pkg.manifest.sources[0].url,
            "GET",
            &pkg.manifest.sources[0].headers,
            None,
            HttpContentType::Json,
            &[],
            &pkg.manifest.resolvers,
            &pkg.manifest.permissions,
            &pkg.manifest.config_schema,
            &serde_json::Map::new(),
            &known_secrets,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err3,
        BusError::ResolverCircuitOpen { failures: 2, .. }
    ));
    assert_eq!(
        st.auth_hits.load(Ordering::SeqCst),
        2,
        "circuit breaker must stop hammering auth endpoint after 2 consecutive failures"
    );

    // Fix upstream & trigger secret update refresh -> circuit resets automatically & poll succeeds!
    st.should_fail.store(false, Ordering::SeqCst);
    let mut rx = bus.subscribe();
    bus.refresh_secret_dependent_sources()
        .expect("secret refresh resets circuit breaker and restarts sources");

    let evt = timeout(Duration::from_secs(5), async {
        loop {
            let e = rx.recv().await.expect("evt");
            if e.topic == "breaker.data" {
                break e;
            }
        }
    })
    .await
    .expect("should receive recovered data event");

    assert_eq!(evt.payload["status"], json!("ok"));
    assert_eq!(evt.payload["metrics"], json!(7));
    assert_eq!(st.auth_hits.load(Ordering::SeqCst), 3);
    assert!(
        !bus.resolver_status(&pkg.manifest.id, "auth", None)
            .circuit_open
    );

    // Strict zero-leakage assertions across Event Bus payload, tracing logs, and SQLite records
    let evt_json = serde_json::to_string(&evt.payload).expect("serialize payload");
    assert!(
        !evt_json.contains(SENSITIVE_RESOLVED_TOKEN),
        "sensitive resolver token leaked into Event Bus payload: {evt_json}"
    );
    assert!(
        !evt_json.contains(SENSITIVE_VAULT_SECRET),
        "vault secret leaked into Event Bus payload: {evt_json}"
    );
    assert!(
        evt.payload["debugEcho"]
            .as_str()
            .is_some_and(|s| s.contains("[REDACTED]")),
        "echoed sensitive token must be scrubbed with [REDACTED]"
    );

    let captured_logs = log_buf.snapshot();
    assert!(
        !captured_logs.contains(SENSITIVE_RESOLVED_TOKEN),
        "sensitive resolver token leaked into logs: {captured_logs}"
    );
    assert!(
        !captured_logs.contains(SENSITIVE_VAULT_SECRET),
        "vault secret leaked into logs: {captured_logs}"
    );

    let stored_widget = store
        .get_widget(&pkg.manifest.id)
        .expect("get widget")
        .expect("widget present");
    let stored_json = serde_json::to_string(&stored_widget).expect("serialize widget");
    assert!(!stored_json.contains(SENSITIVE_RESOLVED_TOKEN));
    assert!(!stored_json.contains(SENSITIVE_VAULT_SECRET));

    // Manual reset also clears cache cleanly
    bus.reset_widget_resolvers(&pkg.manifest.id);
    assert!(!bus.resolver_status(&pkg.manifest.id, "auth", None).cached);

    bus.stop_widget_sources(&pkg.manifest.id);
    server.abort();
}

/// Bonus E2E: local_command resolver step injects extracted stdout into downstream HTTP header
/// without leaking sensitive output to Event Bus.
#[tokio::test]
async fn mode5_local_command_resolver_step_injects_sensitive_stdout_into_http_header() {
    let seen_header = Arc::new(Mutex::new(String::new()));
    let seen_cl = Arc::clone(&seen_header);

    let app = Router::new().route(
        "/verify",
        get(move |headers: HeaderMap| {
            let seen = Arc::clone(&seen_cl);
            async move {
                let val = headers
                    .get("x-cli-token")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default()
                    .to_string();
                *seen.lock().expect("lock") = val.clone();
                Json(json!({
                    "ok": val.to_ascii_lowercase().contains("git version"),
                    "echo": val
                }))
            }
        }),
    );

    let (listener, addr) = bind_local_listener(0).await.expect("bind mock");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let (store, _secrets, bus) = make_bus();
    let mut manifest = sample_widget_manifest("com.pulsehub.mode5", "Mode 5 CLI Resolver");
    manifest.permissions.network = vec![addr.to_string()];
    manifest.permissions.commands = vec!["git".into()];
    manifest.resolvers = vec![ResolverSpec {
        id: "cli_auth".into(),
        label: Some("CLI Token".into()),
        steps: vec![ResolverStepSpec {
            id: "fetch".into(),
            step_type: ResolverStepKind::LocalCommand,
            command: Some("git".into()),
            args: vec!["--version".into()],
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
        cache_ttl_sec: Some(60),
        ..ResolverSpec::default()
    }];
    manifest.topics = vec!["cli.verify".into()];
    manifest.sources = vec![DataSourceSpec {
        id: "verify".into(),
        source_type: "http_poll".into(),
        url: format!("http://{addr}/verify"),
        method: "GET".into(),
        headers: HashMap::from([("X-Cli-Token".into(), "{{resolver:cli_auth.token}}".into())]),
        interval_sec: IntervalSpec::Seconds(30),
        topic: "cli.verify".into(),
        ..DataSourceSpec::default()
    }];

    let pkg = make_pkg(manifest);
    store
        .upsert_widget(&pkg, EventBus::now_ms())
        .expect("upsert");

    let (status, payload) = bus
        .execute_http_with_resolvers(
            &pkg.manifest.id,
            &pkg.manifest.sources[0].url,
            "GET",
            &pkg.manifest.sources[0].headers,
            None,
            HttpContentType::Json,
            &[],
            &pkg.manifest.resolvers,
            &pkg.manifest.permissions,
            &pkg.manifest.config_schema,
            &serde_json::Map::new(),
            &[],
        )
        .await
        .expect("local_command resolver flow succeeds");

    assert_eq!(status, 200);
    assert_eq!(payload["ok"], json!(true));
    let observed = seen_header.lock().expect("lock").clone();
    assert!(observed.to_ascii_lowercase().contains("git version"));
    // Sensitive stdout echoed back by downstream server must be redacted!
    assert_eq!(payload["echo"], json!("[REDACTED]"));

    bus.stop_widget_sources(&pkg.manifest.id);
    server.abort();
}
