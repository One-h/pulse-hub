export type CommandPaletteGroupId =
  | 'canvases'
  | 'sessions'
  | 'artifacts'
  | 'widgets'
  | 'actions'
  | 'contentMatches';

export interface CommandPaletteLocaleMessages {
  commandPalette: {
    triggerLabel: string;
    triggerTitle: (shortcutHint: string) => string;
    triggerAria: (shortcutHint: string) => string;
    dialogAria: string;
    inputPlaceholder: string;
    inputAria: string;
    clearQueryAria: string;
    resultsAria: string;
    emptyTitle: string;
    emptyHint: string;
    groupLabels: Record<CommandPaletteGroupId, string>;
    currentCanvasBadge: string;
    onCurrentCanvasLabel: string;
    addToCurrentCanvasHint: string;
    archivedBadge: string;
    collapsedBadge: string;
    activeBadge: string;
    untitledSession: string;
    openFocusAction: string;
    restoreArtifactHint: string;
    expandArtifactHint: string;
    canvasStats: (cardCount: number, sessionCount: number) => string;
    unreadCountBadge: (count: number) => string;
    pendingCountBadge: (count: number) => string;
    footerNavigate: string;
    footerExecute: string;
    footerSecondaryFocus: string;
    footerClose: string;
    newCanvasDefaultName: (index: number) => string;
    themeSwitchedToast: (themeName: string) => string;
    quickActions: {
      fitToViewTitle: string;
      fitToViewDesc: string;
      resetViewportTitle: string;
      resetViewportDesc: string;
      autoLayoutGridTitle: string;
      autoLayoutGridDesc: string;
      autoLayoutMasonryTitle: string;
      autoLayoutMasonryDesc: string;
      autoLayoutFocusTitle: string;
      autoLayoutFocusDesc: string;
      newSessionTitle: string;
      newSessionDesc: string;
      openDrawerTitle: string;
      closeDrawerTitle: string;
      toggleDrawerDesc: string;
      newCanvasTitle: string;
      newCanvasDesc: string;
      openSettingsAppearanceTitle: string;
      openSettingsAppearanceDesc: string;
      openSettingsAgentTitle: string;
      openSettingsAgentDesc: string;
      openSettingsNotificationsTitle: string;
      openSettingsNotificationsDesc: string;
      openSettingsUpdatesTitle: string;
      openSettingsUpdatesDesc: string;
      openSettingsDesktopTitle: string;
      openSettingsDesktopDesc: string;
      openSettingsExamplesTitle: string;
      openSettingsExamplesDesc: string;
      cycleThemeTitle: string;
      cycleThemeDesc: (currentName: string, nextName: string) => string;
      selectThemeTitle: (themeName: string) => string;
      darkThemeHint: string;
      lightThemeHint: string;
      openNotificationsTitle: string;
      openNotificationsDesc: string;
      openInboxTitle: string;
      openInboxDesc: string;
      showMinimapTitle: string;
      hideMinimapTitle: string;
      toggleMinimapDesc: string;
    };
  };
}
