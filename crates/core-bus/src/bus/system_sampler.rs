use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use sysinfo::System;
use tokio::sync::Mutex;

/// Default snapshot reuse window shared across all `system_metrics` data sources.
pub const DEFAULT_SYSTEM_METRICS_CACHE_TTL: Duration = Duration::from_secs(1);

const CPU_WARMUP_INTERVAL: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CpuMetricsSnapshot {
    pub cpu_percent: f32,
    pub cpu_cores: usize,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MemoryMetricsSnapshot {
    pub used_mb: u64,
    pub total_mb: u64,
    pub memory_percent: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct SystemMetricsSnapshot {
    pub cpu: Option<CpuMetricsSnapshot>,
    pub memory: Option<MemoryMetricsSnapshot>,
}

struct SamplerState {
    sys: System,
    cpu_initialized: bool,
    last_cpu: Option<(Instant, CpuMetricsSnapshot)>,
    last_mem: Option<(Instant, MemoryMetricsSnapshot)>,
}

/// Shared `sysinfo::System` sampler that coalesces concurrent and bursty `system_metrics` reads
/// within a configurable TTL window so multiple widgets reuse one underlying OS refresh.
pub struct SystemMetricsSampler {
    ttl: Duration,
    state: Mutex<SamplerState>,
    refresh_count: AtomicU64,
}

impl Default for SystemMetricsSampler {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemMetricsSampler {
    pub fn new() -> Self {
        Self::with_ttl(DEFAULT_SYSTEM_METRICS_CACHE_TTL)
    }

    pub fn with_ttl(ttl: Duration) -> Self {
        Self {
            ttl,
            state: Mutex::new(SamplerState {
                sys: System::new(),
                cpu_initialized: false,
                last_cpu: None,
                last_mem: None,
            }),
            refresh_count: AtomicU64::new(0),
        }
    }

    pub fn ttl(&self) -> Duration {
        self.ttl
    }

    /// Number of underlying refresh passes executed (incremented at most once per uncached `sample`).
    pub fn refresh_count(&self) -> u64 {
        self.refresh_count.load(Ordering::Relaxed)
    }

    /// Return fresh CPU and/or memory metrics, reusing any cached snapshot captured within `self.ttl`.
    pub async fn sample(&self, want_cpu: bool, want_mem: bool) -> SystemMetricsSnapshot {
        if !want_cpu && !want_mem {
            return SystemMetricsSnapshot::default();
        }

        let mut state = self.state.lock().await;
        let now = Instant::now();

        let cpu_fresh = !want_cpu
            || state
                .last_cpu
                .is_some_and(|(ts, _)| now.saturating_duration_since(ts) < self.ttl);
        let mem_fresh = !want_mem
            || state
                .last_mem
                .is_some_and(|(ts, _)| now.saturating_duration_since(ts) < self.ttl);

        let mut refreshed_any = false;
        if !cpu_fresh {
            if !state.cpu_initialized {
                state.sys.refresh_cpu_usage();
                state.cpu_initialized = true;
                tokio::time::sleep(CPU_WARMUP_INTERVAL).await;
            }
            state.sys.refresh_cpu_usage();
            let cpu_percent = (state.sys.global_cpu_usage() * 10.0).round() / 10.0;
            let cpu_cores = state.sys.cpus().len();
            state.last_cpu = Some((
                Instant::now(),
                CpuMetricsSnapshot {
                    cpu_percent,
                    cpu_cores,
                },
            ));
            refreshed_any = true;
        }

        if !mem_fresh {
            state.sys.refresh_memory();
            let total_mb = state.sys.total_memory() / (1024 * 1024);
            let used_mb = state.sys.used_memory() / (1024 * 1024);
            let memory_percent = if total_mb > 0 {
                ((used_mb as f64 / total_mb as f64) * 1000.0).round() / 10.0
            } else {
                0.0
            };
            state.last_mem = Some((
                Instant::now(),
                MemoryMetricsSnapshot {
                    used_mb,
                    total_mb,
                    memory_percent,
                },
            ));
            refreshed_any = true;
        }

        if refreshed_any {
            self.refresh_count.fetch_add(1, Ordering::Relaxed);
        }

        SystemMetricsSnapshot {
            cpu: if want_cpu {
                state.last_cpu.map(|(_, snap)| snap)
            } else {
                None
            },
            memory: if want_mem {
                state.last_mem.map(|(_, snap)| snap)
            } else {
                None
            },
        }
    }
}
