use crate::error::AppError;
use crate::paths::AppPaths;
use crate::widget_service::write_widget_to_disk;
use core_bus::EventBus;
use widget_pkg::{
    PromoteWidgetResolverResult, SharedResolverSpec, SharedResolverSummary,
    SharedResolverTestResult,
};

/// Typed input for [`SharedResolverService::promote_widget_resolver`].
#[derive(Debug, Clone)]
pub struct PromoteWidgetResolverInput {
    pub widget_id: String,
    pub private_resolver_id: String,
    pub shared_id: String,
    pub name: Option<String>,
    pub description: Option<String>,
    pub allowed_target_hosts: Option<Vec<String>>,
}

/// Application service managing workspace-level shared resolvers and private-to-shared promotion.
#[derive(Clone)]
pub struct SharedResolverService {
    bus: EventBus,
    paths: AppPaths,
}

impl SharedResolverService {
    pub fn new(bus: EventBus, paths: AppPaths) -> Self {
        Self { bus, paths }
    }

    pub fn list(&self) -> Result<Vec<SharedResolverSummary>, AppError> {
        Ok(self.bus.list_shared_resolvers()?)
    }

    pub fn save(&self, spec: SharedResolverSpec) -> Result<SharedResolverSummary, AppError> {
        Ok(self.bus.save_shared_resolver(spec)?)
    }

    pub fn delete(&self, id: &str) -> Result<bool, AppError> {
        Ok(self.bus.delete_shared_resolver(id)?)
    }

    pub fn reset(&self, id: &str) -> Result<SharedResolverSummary, AppError> {
        Ok(self.bus.reset_shared_resolver(id)?)
    }

    pub async fn test(
        &self,
        id: Option<&str>,
        spec: Option<SharedResolverSpec>,
    ) -> Result<SharedResolverTestResult, AppError> {
        Ok(self.bus.test_shared_resolver(id, spec).await?)
    }

    pub fn promote_widget_resolver(
        &self,
        input: PromoteWidgetResolverInput,
    ) -> Result<PromoteWidgetResolverResult, AppError> {
        let result = self.bus.promote_widget_resolver_to_shared(
            &input.widget_id,
            &input.private_resolver_id,
            &input.shared_id,
            input.name.as_deref(),
            input.description.as_deref(),
            input.allowed_target_hosts,
        )?;
        if result.updated_widget.manifest.artifact.is_none() {
            let _ = write_widget_to_disk(&self.paths.widgets_dir, &result.updated_widget);
        }
        Ok(result)
    }
}
