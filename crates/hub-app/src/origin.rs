use std::fmt;

/// Strongly typed caller origin passed from entry adapters into application services.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Origin {
    UiInstall,
    UiImport,
    UiDelete,
    UiCanvasCreate,
    UiCanvasRename,
    UiCanvasDelete,
    UiCanvasRemoveWidget,
    UiAutoLayout,
    UiGatherSessionArtifacts,
    UiContextSharing,
    UiCanvasZonesUpsert,
    UiCanvasZonesDelete,
    UiScheduleUpsert,
    UiScheduleToggle,
    UiScheduleDelete,
    UiScheduleTestFire,
    UiWebhookUpsert,
    UiWebhookToggle,
    UiWebhookDelete,
    UiWebhookTest,
    UiWebhookClearHistory,
    UiQuickCaptureDispatch,
    UiQuickCaptureNote,
    McpWidgetWrite,
    McpWidgetDelete,
    McpCanvasCreate,
    McpCanvasLayout,
    McpCanvasAutoLayout,
    McpCanvasDeliver,
    McpCanvasRichPatch,
    McpCanvasGraphPatch,
    McpRuleUpsert,
    McpRuleDelete,
    McpScheduleUpsert,
    McpScheduleDelete,
    AcpArtifactGraphFork,
    BootstrapSeed,
}

impl Origin {
    /// Returns the exact stable event/audit origin string expected by downstream subscribers.
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::UiInstall => "ui:install",
            Self::UiImport => "ui:import",
            Self::UiDelete => "ui:delete",
            Self::UiCanvasCreate => "ui:canvas.create",
            Self::UiCanvasRename => "ui:canvas.rename",
            Self::UiCanvasDelete => "ui:canvas.delete",
            Self::UiCanvasRemoveWidget => "ui:canvas.remove_widget",
            Self::UiAutoLayout => "ui:auto_layout",
            Self::UiGatherSessionArtifacts => "ui:gather_session_artifacts",
            Self::UiContextSharing => "ui:context_sharing",
            Self::UiCanvasZonesUpsert => "ui:canvas_zones.upsert",
            Self::UiCanvasZonesDelete => "ui:canvas_zones.delete",
            Self::UiScheduleUpsert => "ui:schedule.upsert",
            Self::UiScheduleToggle => "ui:schedule.toggle",
            Self::UiScheduleDelete => "ui:schedule.delete",
            Self::UiScheduleTestFire => "ui:schedule.test_fire",
            Self::UiWebhookUpsert => "ui:webhook.upsert",
            Self::UiWebhookToggle => "ui:webhook.toggle",
            Self::UiWebhookDelete => "ui:webhook.delete",
            Self::UiWebhookTest => "ui:webhook.test",
            Self::UiWebhookClearHistory => "ui:webhook.clear_history",
            Self::UiQuickCaptureDispatch => "ui:quick_capture.dispatch",
            Self::UiQuickCaptureNote => "ui:quick_capture.note",
            Self::McpWidgetWrite => "mcp:widget_write",
            Self::McpWidgetDelete => "mcp:widget_delete",
            Self::McpCanvasCreate => "mcp:canvas_create",
            Self::McpCanvasLayout => "mcp:canvas_layout",
            Self::McpCanvasAutoLayout => "mcp:canvas_auto_layout",
            Self::McpCanvasDeliver => "mcp:canvas_deliver",
            Self::McpCanvasRichPatch => "mcp:canvas_rich_patch",
            Self::McpCanvasGraphPatch => "mcp:canvas_graph_patch",
            Self::McpRuleUpsert => "mcp:rule_upsert",
            Self::McpRuleDelete => "mcp:rule_delete",
            Self::McpScheduleUpsert => "mcp:schedule_upsert",
            Self::McpScheduleDelete => "mcp:schedule_delete",
            Self::AcpArtifactGraphFork => "acp:artifact_graph_fork",
            Self::BootstrapSeed => "bootstrap:seed",
        }
    }
}

impl AsRef<str> for Origin {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl fmt::Display for Origin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl From<Origin> for String {
    fn from(origin: Origin) -> Self {
        origin.as_str().to_string()
    }
}
