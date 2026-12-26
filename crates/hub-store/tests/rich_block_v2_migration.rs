use hub_contracts::blocks::RichBlock;
use hub_contracts::graph::DEFAULT_GRAPH_BRANCH_ID;
use hub_store::{StateStore, LATEST_SCHEMA_VERSION};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::PathBuf;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self) -> &PathBuf {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn read_user_version(db_path: &PathBuf) -> i32 {
    let conn = Connection::open(db_path).expect("open raw sqlite");
    conn.query_row("PRAGMA user_version;", [], |r| r.get(0))
        .expect("query user_version")
}

#[test]
fn v1_fixture_with_legacy_rich_blocks_migrates_to_v2_cleanly_and_preserves_unknown() {
    let temp = TempDirGuard::new("pulse-hub-v2-rich-migration");
    let db_path = temp.path().join("v1_legacy_blocks.sqlite");

    // 1. Seed a baseline database, inject pre-v2 legacy blocks in all 3 tables, and rewind user_version = 1.
    {
        let store = StateStore::open_file(&db_path).expect("create initial db");
        drop(store);
    }

    let legacy_rich_state = json!({
        "title": "Legacy Rich Card",
        "blocks": [
            {
                "id": "diag-legacy",
                "type": "diagram",
                "direction": "down",
                "nodes": [
                    { "id": "n1", "label": "Gateway", "sub": "Ingress", "shape": "oval", "state": "running", "color": "sky" }
                ],
                "edges": []
            },
            {
                "id": "tbl-legacy",
                "type": "table",
                "columns": ["Service", { "title": "Status" }],
                "rows": [["bus", { "text": "healthy\\nOK", "tone": "ok" }]]
            },
            {
                "id": "chk-legacy",
                "type": "checklist",
                "items": [
                    { "text": "Verify schema\\nStep", "done": true, "tone": "info" }
                ]
            },
            {
                "id": "row-legacy",
                "type": "row",
                "blocks": [
                    { "type": "callout", "title": "Note", "content": "Body\\nLine", "tone": "error" }
                ]
            },
            {
                "type": "legacy_custom_block",
                "id": "custom-1",
                "arbitraryNested": { "keep": [1, 2, 3], "flag": true }
            }
        ]
    });

    let legacy_graph_op = json!({
        "op": "add_node",
        "id": "node-1",
        "title": "Graph Legacy Node",
        "status": "exploring",
        "blocks": [
            { "type": "callout", "title": "Why", "body": "Legacy body text", "tone": "warn" },
            {
                "type": "sketch",
                "layout": "stack",
                "shapes": [
                    { "id": "box-1", "kind": "rect", "width": 180, "height": 64, "content": "Box", "color": "info" }
                ]
            }
        ]
    });

    let legacy_graph_widget_state = json!({
        "title": "Legacy Graph Widget",
        "graph": {
            "nodes": [
                {
                    "id": "node-1",
                    "title": "Graph Legacy Node",
                    "blocks": [
                        { "type": "callout", "title": "Snap", "text": "Legacy snap text" }
                    ]
                }
            ]
        }
    });

    {
        let conn = Connection::open(&db_path).expect("open raw sqlite");
        conn.execute(
            "INSERT INTO widgets (id, manifest_json, logic_js, view_js, view_html, archived_at, updated_at)
             VALUES (?1, ?2, NULL, 'export function render() { return false; }', NULL, NULL, 1000)",
            params![
                "com.pulsehub.artifact.legacy-rich",
                json!({
                    "id": "com.pulsehub.artifact.legacy-rich",
                    "name": "Legacy Rich Card",
                    "version": "0.1.0",
                    "description": "legacy fixture",
                    "author": "test",
                    "permissions": { "network": [] },
                    "artifact": {
                        "artifactId": "legacy-rich",
                        "kind": "rich",
                        "version": 1,
                        "liveStatus": "static"
                    }
                })
                .to_string(),
            ],
        )
        .expect("insert rich widget");

        conn.execute(
            "INSERT INTO widget_states (widget_id, state_json, updated_at) VALUES (?1, ?2, 1000)",
            params![
                "com.pulsehub.artifact.legacy-rich",
                legacy_rich_state.to_string(),
            ],
        )
        .expect("insert rich widget state");

        conn.execute(
            "INSERT INTO widget_states (widget_id, state_json, updated_at) VALUES (?1, ?2, 1000)",
            params![
                "com.pulsehub.artifact.legacy-graph",
                legacy_graph_widget_state.to_string(),
            ],
        )
        .expect("insert graph widget state");

        conn.execute(
            "INSERT INTO artifact_rich_steps (artifact_id, seq, ts, note, added_block_ids_json, added_shape_ids_json, state_json)
             VALUES (?1, 1, 1000, 'step 1', '[]', '[]', ?2)",
            params!["legacy-rich", legacy_rich_state.to_string()],
        )
        .expect("insert rich step");

        conn.execute(
            "INSERT INTO artifact_graph_branches (artifact_id, branch_id, title, created_at)
             VALUES (?1, ?2, 'main', 1000)",
            params!["legacy-graph", DEFAULT_GRAPH_BRANCH_ID],
        )
        .expect("insert graph branch");

        conn.execute(
            "INSERT INTO artifact_graph_ops (artifact_id, branch_id, seq, parent_seq, ts, op_json)
             VALUES (?1, ?2, 1, NULL, 1000, ?3)",
            params![
                "legacy-graph",
                DEFAULT_GRAPH_BRANCH_ID,
                legacy_graph_op.to_string(),
            ],
        )
        .expect("insert graph op");

        conn.pragma_update(None, "user_version", 1)
            .expect("set user_version = 1");
    }

    assert_eq!(read_user_version(&db_path), 1);

    // 2. Opening with StateStore runs v2 migration automatically.
    let store = StateStore::open_file(&db_path).expect("migrate v1 fixture to v2");
    let schema_version = read_user_version(&db_path);
    assert_eq!(schema_version, LATEST_SCHEMA_VERSION);
    assert!(schema_version >= 2);

    // 3. Verify widget_states rich card blocks are normalized and parse cleanly as Vec<RichBlock>.
    let rich_state = store
        .get_widget_state("com.pulsehub.artifact.legacy-rich")
        .expect("get rich state")
        .expect("rich state exists");
    let raw_blocks = rich_state.state["blocks"].as_array().expect("blocks array");
    let parsed_blocks: Vec<RichBlock> =
        serde_json::from_value(Value::Array(raw_blocks.clone())).expect("parse as Vec<RichBlock>");
    assert_eq!(parsed_blocks.len(), 5);
    assert_eq!(raw_blocks[0]["type"], json!("flow"));
    assert_eq!(raw_blocks[0]["direction"], json!("TB"));
    assert_eq!(raw_blocks[0]["nodes"][0]["sublabel"], json!("Ingress"));
    assert_eq!(raw_blocks[0]["nodes"][0]["shape"], json!("ellipse"));
    assert_eq!(raw_blocks[0]["nodes"][0]["state"], json!("doing"));
    assert_eq!(raw_blocks[0]["nodes"][0]["color"], json!("blue"));

    assert_eq!(
        raw_blocks[1]["columns"],
        json!([
            { "key": "Service", "label": "Service" },
            { "key": "Status", "label": "Status" }
        ])
    );
    assert_eq!(raw_blocks[1]["rows"][0][1]["text"], json!("healthy\nOK"));
    assert_eq!(raw_blocks[1]["rows"][0][1]["tone"], json!("success"));

    assert_eq!(
        raw_blocks[2]["items"][0]["label"],
        json!("Verify schema\nStep")
    );
    assert_eq!(raw_blocks[2]["items"][0]["checked"], json!(true));
    assert_eq!(raw_blocks[2]["items"][0]["tone"], json!("accent"));

    assert_eq!(raw_blocks[3]["children"][0]["detail"], json!("Body\nLine"));
    assert_eq!(raw_blocks[3]["children"][0]["tone"], json!("danger"));

    // Unknown block preserved verbatim with every arbitrary field intact
    assert!(parsed_blocks[4].is_unknown());
    assert_eq!(raw_blocks[4]["type"], json!("legacy_custom_block"));
    assert_eq!(
        raw_blocks[4]["arbitraryNested"],
        json!({ "keep": [1, 2, 3], "flag": true })
    );

    // 4. Verify artifact_rich_steps snapshot normalized identically.
    let step = store
        .read_rich_step_snapshot("legacy-rich", "com.pulsehub.artifact.legacy-rich", Some(1))
        .expect("read rich step snapshot");
    assert_eq!(step.state["blocks"][0]["type"], json!("flow"));
    assert_eq!(
        step.state["blocks"][3]["children"][0]["detail"],
        json!("Body\nLine")
    );

    // 5. Verify graph ops (stored in artifact_graph_ops) & widget_states graph snapshot.
    let (graph_branches, graph_ops_by_branch) = store
        .list_graph_ops_by_branch("legacy-graph")
        .expect("list migrated graph ops");
    assert!(graph_branches
        .iter()
        .any(|b| b.branch_id == DEFAULT_GRAPH_BRANCH_ID));
    let main_ops = graph_ops_by_branch
        .get(DEFAULT_GRAPH_BRANCH_ID)
        .expect("main branch ops");
    assert_eq!(main_ops.len(), 1);
    let hub_contracts::graph::GraphOp::AddNode {
        blocks: op_blocks, ..
    } = &main_ops[0].op
    else {
        panic!("expected AddNode op");
    };
    assert_eq!(op_blocks.len(), 2);
    let g_b0 = serde_json::to_value(&op_blocks[0]).expect("callout");
    let g_b1 = serde_json::to_value(&op_blocks[1]).expect("sketch");
    assert_eq!(g_b0["detail"], json!("Legacy body text"));
    assert_eq!(g_b0["tone"], json!("warning"));
    assert_eq!(g_b1["shapes"][0]["w"], json!(180.0));
    assert_eq!(g_b1["shapes"][0]["h"], json!(64.0));
    assert_eq!(g_b1["shapes"][0]["text"], json!("Box"));
    assert_eq!(g_b1["shapes"][0]["color"], json!("blue"));

    let graph_widget_state = store
        .get_widget_state("com.pulsehub.artifact.legacy-graph")
        .expect("get graph widget state")
        .expect("graph widget state exists");
    assert_eq!(
        graph_widget_state.state["graph"]["nodes"][0]["blocks"][0]["detail"],
        json!("Legacy snap text")
    );
    drop(store);

    // 6. Verify strict idempotency on reopen.
    let reopened = StateStore::open_file(&db_path).expect("reopen migrated db");
    assert_eq!(read_user_version(&db_path), LATEST_SCHEMA_VERSION);
    let reopened_state = reopened
        .get_widget_state("com.pulsehub.artifact.legacy-rich")
        .expect("re-read state")
        .expect("state exists");
    assert_eq!(reopened_state.state, rich_state.state);
}
