use super::EventBus;
use hub_contracts::events::{HubEvent, HubWebhookTargetsUpdatedPayload};
use hub_contracts::webhooks::WebhookDispatchRequest;
use std::sync::atomic::Ordering;
use tokio::runtime::Handle;
use tokio::sync::broadcast;

impl EventBus {
    pub(super) fn ensure_webhook_worker_started(&self) {
        let handle = self
            .scheduler
            .runtime_handle
            .read()
            .ok()
            .and_then(|g| g.clone())
            .or_else(|| Handle::try_current().ok());
        let Some(rt_handle) = handle else {
            return;
        };
        if self
            .webhook_worker_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        // Subscribe before spawning so dispatches emitted immediately after startup are never lost.
        let mut rx = self.notifications.subscribe_webhook_dispatches();
        let bus = self.clone();
        let worker_handle = rt_handle.clone();
        rt_handle.spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(dispatch) => {
                        let bus_clone = bus.clone();
                        worker_handle.spawn(async move {
                            bus_clone.execute_webhook_dispatch(dispatch).await;
                        });
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    async fn execute_webhook_dispatch(&self, dispatch: WebhookDispatchRequest) {
        let dispatcher = self.webhooks();
        if let Some(entry) = dispatcher.execute_dispatch(&dispatch).await {
            self.notifications
                .emit_webhook_delivery_update(entry.clone());
            self.publish_hub(
                HubEvent::WebhookTargetsUpdated(HubWebhookTargetsUpdatedPayload {
                    action: "delivery".to_string(),
                    target_id: Some(entry.target_id),
                    enabled: None,
                    updated_at: Some(entry.delivered_at),
                }),
                "webhook:dispatcher",
            );
        }
    }
}
