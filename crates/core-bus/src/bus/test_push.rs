use super::EventBus;
use hub_contracts::bus::BusEvent;
use serde_json::{json, Value};
use uuid::Uuid;

pub const TEST_PUSH_SOURCE: &str = "ui:test_push";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TestPushSampleValues {
    pub value: u32,
    pub latency_ms: u32,
    pub remaining_sec: u32,
}

impl TestPushSampleValues {
    pub fn random() -> Self {
        Self {
            value: random_u32_range(20, 75),
            latency_ms: random_u32_range(4, 25),
            remaining_sec: random_u32_range(300, 1100),
        }
    }
}

fn random_u32_range(start: u32, len: u32) -> u32 {
    let bytes = *Uuid::new_v4().as_bytes();
    let raw = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    start + (raw % len.max(1))
}

pub fn build_test_push_payloads(sample: TestPushSampleValues) -> Vec<(&'static str, Value)> {
    let val = sample.value;
    vec![
        (
            "system.pulse",
            json!({
                "value": val,
                "status": if val >= 80 { "error" } else { "ok" },
            }),
        ),
        (
            "system.metrics",
            json!({
                "service": "Pulse Core",
                "status": if val >= 80 { "degraded" } else { "healthy" },
                "latencyMs": sample.latency_ms,
            }),
        ),
        (
            "focus.timer",
            json!({
                "mode": if val >= 75 { "break" } else { "focus" },
                "label": if val >= 75 { "Short Break" } else { "Deep Work" },
                "remainingSec": sample.remaining_sec,
                "totalSec": 25 * 60,
                "cycle": 3,
            }),
        ),
        (
            "alerts.webhook",
            json!({
                "title": if val >= 80 { "High Load Spike" } else { "Release Build #42" },
                "detail": if val >= 80 {
                    format!("CPU {val}% spike")
                } else {
                    "macOS + Win green".to_string()
                },
                "severity": if val >= 80 { "warning" } else { "ok" },
            }),
        ),
    ]
}

impl EventBus {
    pub fn publish_test_push(&self) -> Vec<BusEvent> {
        self.publish_test_push_with_sample(TestPushSampleValues::random())
    }

    pub fn publish_test_push_with_sample(&self, sample: TestPushSampleValues) -> Vec<BusEvent> {
        build_test_push_payloads(sample)
            .into_iter()
            .map(|(topic, payload)| self.publish(topic, payload, TEST_PUSH_SOURCE))
            .collect()
    }
}
