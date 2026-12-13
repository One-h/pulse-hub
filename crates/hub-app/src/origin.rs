use std::fmt;

/// Strongly typed caller origin passed from entry adapters into application services.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Origin {
    UiInstall,
    UiImport,
    UiDelete,
    McpWidgetWrite,
    McpWidgetDelete,
    McpCanvasDeliver,
    McpCanvasRichPatch,
    BootstrapSeed,
}

impl Origin {
    /// Returns the exact stable event/audit origin string expected by downstream subscribers.
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::UiInstall => "ui:install",
            Self::UiImport => "ui:import",
            Self::UiDelete => "ui:delete",
            Self::McpWidgetWrite => "mcp:widget_write",
            Self::McpWidgetDelete => "mcp:widget_delete",
            Self::McpCanvasDeliver => "mcp:canvas_deliver",
            Self::McpCanvasRichPatch => "mcp:canvas_rich_patch",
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
