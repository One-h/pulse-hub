use crate::error::BusError;
use crate::proxy::NetworkProxy;
use crate::store::StateStore;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;
use tracing::{debug, warn};
use widget_pkg::{BusEvent, WidgetPackage};

const MAX_SAMPLES_PER_TOPIC: usize = 20;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicSummary {
    pub topic: String,
    pub sample_count: usize,
    pub last_ts: i64,
}

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<BusEvent>,
    samples: Arc<RwLock<HashMap<String, VecDeque<BusEvent>>>>,
    store: StateStore,
    proxy: NetworkProxy,
    is_hidden: Arc<AtomicBool>,
    poll_handles: Arc<RwLock<HashMap<String, Vec<JoinHandle<()>>>>>,
}

impl EventBus {
    pub fn new(store: StateStore, proxy: NetworkProxy) -> Self {
        let (tx, _) = broadcast::channel(512);
        Self {
            tx,
            samples: Arc::new(RwLock::new(HashMap::new())),
            store,
            proxy,
            is_hidden: Arc::new(AtomicBool::new(false)),
            poll_handles: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn store(&self) -> &StateStore {
        &self.store
    }

    pub fn proxy(&self) -> &NetworkProxy {
        &self.proxy
    }

    pub fn set_window_hidden(&self, hidden: bool) {
        self.is_hidden.store(hidden, Ordering::Relaxed);
    }

    pub fn is_window_hidden(&self) -> bool {
        self.is_hidden.load(Ordering::Relaxed)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<BusEvent> {
        self.tx.subscribe()
    }

    pub fn now_ms() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    }

    pub fn publish(
        &self,
        topic: impl Into<String>,
        payload: Value,
        source: impl Into<String>,
    ) -> BusEvent {
        let event = BusEvent {
            topic: topic.into(),
            payload,
            ts: Self::now_ms(),
            source: source.into(),
        };

        if let Ok(mut guard) = self.samples.write() {
            let queue = guard.entry(event.topic.clone()).or_default();
            if queue.len() >= MAX_SAMPLES_PER_TOPIC {
                queue.pop_front();
            }
            queue.push_back(event.clone());
        }

        let _ = self.tx.send(event.clone());
        event
    }

    pub fn list_topics(&self) -> Vec<TopicSummary> {
        let Ok(guard) = self.samples.read() else {
            return Vec::new();
        };
        let mut out: Vec<TopicSummary> = guard
            .iter()
            .map(|(topic, q)| TopicSummary {
                topic: topic.clone(),
                sample_count: q.len(),
                last_ts: q.back().map_or(0, |e| e.ts),
            })
            .collect();
        out.sort_by_key(|b| std::cmp::Reverse(b.last_ts));
        out
    }

    pub fn inspect_topic(&self, topic: &str, limit: usize) -> Vec<BusEvent> {
        let Ok(guard) = self.samples.read() else {
            return Vec::new();
        };
        let Some(queue) = guard.get(topic) else {
            return Vec::new();
        };
        queue.iter().rev().take(limit).cloned().collect()
    }

    /// Register or refresh all declarative `http_poll` sources for a widget package.
    pub fn schedule_widget_sources(&self, pkg: &WidgetPackage) -> Result<(), BusError> {
        pkg.validate()?;
        self.stop_widget_sources(&pkg.manifest.id);

        let mut handles = Vec::new();
        for src in &pkg.manifest.sources {
            if src.source_type != "http_poll" {
                continue;
            }
            let bus = self.clone();
            let permissions = pkg.manifest.permissions.clone();
            let source = src.clone();
            let widget_id = pkg.manifest.id.clone();

            let handle = tokio::spawn(async move {
                let base_interval = Duration::from_secs(source.interval_sec.max(1));
                loop {
                    let is_high = source.priority.as_deref() == Some("high");
                    if bus.is_window_hidden() && !is_high {
                        tokio::time::sleep(base_interval * 4).await;
                        continue;
                    }

                    match bus
                        .proxy
                        .fetch_json(
                            &source.url,
                            &source.method,
                            &source.headers,
                            None,
                            &permissions,
                        )
                        .await
                    {
                        Ok(payload) => {
                            debug!(widget_id = %widget_id, source_id = %source.id, topic = %source.topic, "pull source succeeded");
                            bus.publish(
                                source.topic.clone(),
                                payload,
                                format!("pull:{}:{}", widget_id, source.id),
                            );
                        }
                        Err(err) => {
                            warn!(widget_id = %widget_id, source_id = %source.id, error = %err, "pull source failed");
                        }
                    }

                    tokio::time::sleep(base_interval).await;
                }
            });
            handles.push(handle);
        }

        if let Ok(mut guard) = self.poll_handles.write() {
            guard.insert(pkg.manifest.id.clone(), handles);
        }
        Ok(())
    }

    pub fn stop_widget_sources(&self, widget_id: &str) {
        if let Ok(mut guard) = self.poll_handles.write() {
            if let Some(handles) = guard.remove(widget_id) {
                for handle in handles {
                    handle.abort();
                }
            }
        }
    }
}
