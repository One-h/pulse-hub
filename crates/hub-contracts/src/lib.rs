pub mod acp;
pub mod analytics;
pub mod artifact;
pub mod blocks;
pub mod bus;
pub mod canvas;
pub mod desktop;
pub mod error;
pub mod events;
pub mod flow;
pub mod graph;
pub mod hitl;
pub mod ipc;
pub mod notifications;
pub mod rich;
pub mod schedules;
pub mod search;
pub mod series;
pub mod sketch;
pub mod validation;
pub mod webhooks;

pub use error::ContractError;

pub(crate) fn default_true() -> bool {
    true
}
