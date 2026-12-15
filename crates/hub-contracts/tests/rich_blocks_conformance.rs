use hub_contracts::blocks::{RichBlock, RichBlockKind};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

#[derive(Debug, Deserialize)]
struct RichBlocksFixtureFile {
    cases: Vec<RichBlockFixtureCase>,
}

#[derive(Debug, Deserialize)]
struct RichBlockFixtureCase {
    name: String,
    input: Value,
    expected: Value,
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("workspace root")
        .to_path_buf()
}

fn load_all_fixture_files() -> Vec<(String, RichBlocksFixtureFile)> {
    let dir = repo_root().join("fixtures/rich-blocks");
    let mut paths: Vec<PathBuf> = std::fs::read_dir(&dir)
        .expect("read fixtures/rich-blocks directory")
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                Some(path)
            } else {
                None
            }
        })
        .collect();
    paths.sort();

    assert!(
        !paths.is_empty(),
        "fixtures/rich-blocks must contain at least one .json fixture file"
    );

    paths
        .into_iter()
        .map(|path| {
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("unknown.json")
                .to_string();
            let raw = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("failed to read {file_name}: {e}"));
            let parsed: RichBlocksFixtureFile = serde_json::from_str(&raw)
                .unwrap_or_else(|e| panic!("failed to parse {file_name}: {e}"));
            assert!(
                !parsed.cases.is_empty(),
                "fixture file {file_name} must contain at least one case"
            );
            (file_name, parsed)
        })
        .collect()
}

fn normalize_json_numbers(val: Value) -> Value {
    match val {
        Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                if f.is_finite()
                    && f.fract() == 0.0
                    && (-9_007_199_254_740_991.0..=9_007_199_254_740_991.0).contains(&f)
                {
                    return Value::Number((f as i64).into());
                }
            }
            Value::Number(n)
        }
        Value::Array(arr) => Value::Array(arr.into_iter().map(normalize_json_numbers).collect()),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| (k, normalize_json_numbers(v)))
                .collect(),
        ),
        other => other,
    }
}

#[test]
fn rich_blocks_deserialize_and_serialize_match_shared_fixtures() {
    let files = load_all_fixture_files();
    let mut seen_names = BTreeSet::new();
    let mut covered_canonical_kinds = BTreeSet::new();
    let mut saw_unknown = false;

    for (file_name, fixture) in files {
        for case in fixture.cases {
            assert!(
                seen_names.insert(case.name.clone()),
                "duplicate fixture case name '{}' in {file_name}",
                case.name
            );

            let block: RichBlock = serde_json::from_value(case.input.clone()).unwrap_or_else(|e| {
                panic!(
                    "case '{}' ({file_name}) failed to deserialize: {e}",
                    case.name
                )
            });

            if block.is_unknown() {
                saw_unknown = true;
            } else if let Some(kind) = RichBlockKind::parse_alias(block.block_type()) {
                covered_canonical_kinds.insert(kind.as_str());
            }

            let actual = serde_json::to_value(&block).unwrap_or_else(|e| {
                panic!(
                    "case '{}' ({file_name}) failed to serialize: {e}",
                    case.name
                )
            });

            assert_eq!(
                normalize_json_numbers(actual),
                normalize_json_numbers(case.expected),
                "Rust RichBlock conformance mismatch in case '{}' ({file_name})",
                case.name
            );
        }
    }

    let all_kinds: BTreeSet<&'static str> = RichBlockKind::ALL
        .iter()
        .map(RichBlockKind::as_str)
        .collect();
    assert_eq!(
        covered_canonical_kinds, all_kinds,
        "shared fixtures must cover all 18 canonical RichBlockKind variants"
    );
    assert!(
        saw_unknown,
        "shared fixtures must cover at least one Unknown RichBlock variant"
    );
}
