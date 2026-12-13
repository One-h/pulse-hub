mod common;

use common::in_memory_store;
use hub_contracts::canvas::{CanvasLayoutItem, CanvasZone, CanvasZoneColor, DEFAULT_CANVAS_ID};
use hub_store::{validate_canvas_zone_color, StateStore, StoreError};
use rusqlite::Connection;

fn make_zone(id: &str, canvas_id: &str, title: &str, color: CanvasZoneColor) -> CanvasZone {
    CanvasZone {
        id: id.to_string(),
        canvas_id: canvas_id.to_string(),
        title: title.to_string(),
        color,
        x: 40.0,
        y: 60.0,
        w: 560.0,
        h: 360.0,
        z_index: 1,
        collapsed: false,
        updated_at: 1_700_000_000_000,
    }
}

#[test]
fn canvas_zones_crud_migration_and_color_validation() {
    let store = in_memory_store();

    // Empty initially
    assert!(store
        .list_canvas_zones(DEFAULT_CANVAS_ID)
        .expect("list empty zones")
        .is_empty());

    // Color validation rejects invalid colors and accepts all 6 semantic colors
    for color in CanvasZoneColor::ALL {
        assert_eq!(
            validate_canvas_zone_color(color.as_str()).expect("valid color"),
            color
        );
    }
    let bad_color = validate_canvas_zone_color("neon-pink");
    assert!(matches!(bad_color, Err(StoreError::InvalidCanvas(_))));
    assert!(serde_json::from_str::<CanvasZoneColor>("\"neon-pink\"").is_err());

    // Create two zones and verify ordering by z_index
    let mut z1 = make_zone(
        "zone-1",
        DEFAULT_CANVAS_ID,
        "Issue #353 研发",
        CanvasZoneColor::Blue,
    );
    z1.z_index = 2;
    let mut z2 = make_zone(
        "zone-2",
        DEFAULT_CANVAS_ID,
        "监控与指标",
        CanvasZoneColor::Teal,
    );
    z2.z_index = 1;
    z2.x = 640.0;

    store.upsert_canvas_zone(&z1, 100).expect("upsert z1");
    store.upsert_canvas_zone(&z2, 200).expect("upsert z2");

    let listed = store
        .list_canvas_zones(DEFAULT_CANVAS_ID)
        .expect("list zones");
    assert_eq!(listed.len(), 2);
    assert_eq!(listed[0].id, "zone-2");
    assert_eq!(listed[1].id, "zone-1");

    // Update title, color, geometry, collapsed
    let updated = CanvasZone {
        title: "已重命名分区".into(),
        color: CanvasZoneColor::Violet,
        x: 120.0,
        y: 140.0,
        w: 620.0,
        h: 420.0,
        collapsed: true,
        updated_at: 1_700_000_001_000,
        ..z1.clone()
    };
    let saved = store.upsert_canvas_zone(&updated, 300).expect("update z1");
    assert_eq!(saved.title, "已重命名分区");
    assert_eq!(saved.color, CanvasZoneColor::Violet);
    assert!(saved.collapsed);

    let fetched = store
        .get_canvas_zone("zone-1")
        .expect("get zone")
        .expect("zone exists");
    assert_eq!(fetched, saved);

    // Reject empty id / empty title / non-positive dimensions
    let mut invalid_title = z1.clone();
    invalid_title.title = "   ".into();
    assert!(matches!(
        store.upsert_canvas_zone(&invalid_title, 400),
        Err(StoreError::InvalidCanvas(_))
    ));

    let mut invalid_size = z1;
    invalid_size.w = 0.0;
    assert!(matches!(
        store.upsert_canvas_zone(&invalid_size, 400),
        Err(StoreError::InvalidCanvas(_))
    ));

    // Deleting a zone must NOT delete canvas card layouts
    let card_layout = CanvasLayoutItem {
        canvas_id: DEFAULT_CANVAS_ID.into(),
        widget_id: "com.pulsehub.pulse-radar".into(),
        x: 160.0,
        y: 200.0,
        w: 320,
        h: 180,
        visible: true,
        z_index: 1,
        pinned: false,
    };
    store.upsert_layout(&card_layout).expect("upsert layout");
    assert!(store.delete_canvas_zone("zone-1").expect("delete zone-1"));
    assert!(!store
        .delete_canvas_zone("zone-1")
        .expect("delete missing zone-1"));
    assert!(store
        .get_canvas_zone("zone-1")
        .expect("get deleted")
        .is_none());
    let layouts_after = store
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("list layouts");
    assert_eq!(layouts_after.len(), 1);
    assert_eq!(layouts_after[0].widget_id, "com.pulsehub.pulse-radar");
}

#[test]
fn deleting_canvas_cascades_canvas_zones_without_affecting_other_canvases() {
    let store = in_memory_store();
    store
        .create_canvas("canvas-work", "研发工作区")
        .expect("create canvas");

    let z_default = make_zone(
        "zone-default",
        DEFAULT_CANVAS_ID,
        "默认区",
        CanvasZoneColor::Gray,
    );
    let z_work_a = make_zone(
        "zone-work-a",
        "canvas-work",
        "前端区",
        CanvasZoneColor::Green,
    );
    let z_work_b = make_zone(
        "zone-work-b",
        "canvas-work",
        "后端区",
        CanvasZoneColor::Orange,
    );

    store
        .upsert_canvas_zone(&z_default, 100)
        .expect("upsert default");
    store
        .upsert_canvas_zone(&z_work_a, 100)
        .expect("upsert work a");
    store
        .upsert_canvas_zone(&z_work_b, 100)
        .expect("upsert work b");

    let outcome = store
        .delete_canvas_with_cleanup("canvas-work")
        .expect("delete canvas");
    assert!(outcome.deleted);
    assert!(store
        .list_canvas_zones("canvas-work")
        .expect("list deleted canvas zones")
        .is_empty());

    let default_zones = store
        .list_canvas_zones(DEFAULT_CANVAS_ID)
        .expect("list default zones");
    assert_eq!(default_zones.len(), 1);
    assert_eq!(default_zones[0].id, "zone-default");
}

#[test]
fn lossless_migration_adds_canvas_zones_table_to_legacy_db() {
    let dir = std::env::temp_dir().join(format!("pulse-hub-zones-mig-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create temp dir");
    let db_path = dir.join("legacy.sqlite");
    {
        let conn = Connection::open(&db_path).expect("open legacy db");
        conn.execute_batch(
            "
            CREATE TABLE canvases (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0
            );
            INSERT INTO canvases (id, name, sort_order) VALUES ('default', '默认画布', 0);
            CREATE TABLE canvas_layout (
                canvas_id TEXT NOT NULL DEFAULT 'default',
                widget_id TEXT NOT NULL,
                x REAL NOT NULL,
                y REAL NOT NULL,
                w INTEGER NOT NULL,
                h INTEGER NOT NULL,
                visible INTEGER NOT NULL DEFAULT 1,
                z_index INTEGER NOT NULL DEFAULT 0,
                pinned INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (canvas_id, widget_id)
            );
            INSERT INTO canvas_layout (canvas_id, widget_id, x, y, w, h)
            VALUES ('default', 'com.pulsehub.pulse-radar', 80.0, 100.0, 320, 180);
            ",
        )
        .expect("seed legacy tables");
    }

    let store = StateStore::open_file(&db_path).expect("migrate legacy db");
    let layouts = store
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("preserve legacy layouts");
    assert_eq!(layouts.len(), 1);

    let zone = make_zone(
        "migrated-zone",
        DEFAULT_CANVAS_ID,
        "迁移后分区",
        CanvasZoneColor::Blue,
    );
    let saved = store
        .upsert_canvas_zone(&zone, 500)
        .expect("insert zone after migration");
    assert_eq!(saved.id, "migrated-zone");
}
