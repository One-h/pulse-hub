import type { ToastsLocaleMessages } from '../../types/toasts';

export const enUSToasts: ToastsLocaleMessages = {
  errorToast: {
    showDetails: 'Technical details',
    hideDetails: 'Hide details',
    copyDetails: 'Copy details',
    copiedDetails: 'Copied',
    closeLabel: 'Dismiss alert',
  },
  errorFeedback: {
    fallbackSummary: 'Action could not be completed',
    networkSuggestion: 'Check your network connection or verify the local service is running, then try again.',
    timeoutSuggestion: 'The request timed out. Please try again shortly.',
    authSuggestion: 'Authorization failed. Check your API token or secret configuration.',
    validationSuggestion: 'Input format or configuration is incomplete. Review the fields and try again.',
    permissionSuggestion: 'Required permissions are missing. Confirm authorization in widget settings.',
    runtimeSuggestion: 'Widget runtime encountered an error. Click the widget to retry or reopen it.',
    genericSuggestion: 'Check the current settings and try again, or expand technical details to troubleshoot.',
  },
  toasts: {
    developerModeOn: 'Developer Mode enabled',
    developerModeOff: 'Developer Mode disabled',
    hitlDismissed: 'Interaction request dismissed',
    hitlSubmittedChoice: (choice) => `Submitted response: ${choice}`,
    hitlSubmittedForm: 'Submitted form response',
    hitlSubmitFailed: 'Failed to submit response',
    hitlAlreadyResolved: 'This item was already handled or expired; inbox refreshed',
    hitlClearedCard: 'Cleared temporary card',
    hitlClearedCompleted: (count) =>
      count === 1 ? 'Cleared 1 completed card' : `Cleared ${count} completed cards`,
    hitlClearedAll: (count, keptPending) => {
      const cardText = count === 1 ? '1 temporary card' : `${count} temporary cards`;
      if (keptPending > 0) {
        const pendingText =
          keptPending === 1 ? '1 pending request kept' : `${keptPending} pending requests kept`;
        return `Cleared ${cardText} (${pendingText})`;
      }
      return `Cleared ${cardText}`;
    },
    hitlNothingToClear: 'No temporary cards to clear',
    hitlClearFailed: 'Failed to clear alert card',
    notifSavedRule: (name) => `Saved notification rule "${name}"`,
    notifSaveFailed: 'Failed to save alert rule',
    notifToggleFailed: 'Failed to toggle alert rule',
    notifDeletedRule: 'Deleted notification rule',
    notifDeleteFailed: 'Failed to delete alert rule',
    notifTestTriggered: (ruleName) => `Test triggered "${ruleName}"`,
    notifTestFailed: 'Failed to trigger test alert',
    notifMutedOn: 'Global notifications muted',
    notifRoutingPaused: 'Paused automatic event routing (desktop alerts stay active)',
    notifRoutingResumed: 'Resumed automatic event routing',
    notifSettingsUpdated: 'Notification settings updated',
    notifSettingsFailed: 'Failed to update notification settings',
    notifClearedHistory: 'Cleared notification history',
    notifClearedRoutingHistory: 'Cleared event routing history',
    notifClearHistoryFailed: 'Failed to clear alert history',
    scheduleSaved: (name) => `Saved schedule "${name}"`,
    scheduleSaveFailed: 'Failed to save schedule',
    scheduleToggleFailed: 'Failed to toggle schedule',
    scheduleDeleted: 'Deleted schedule',
    scheduleDeleteFailed: 'Failed to delete schedule',
    scheduleTestFired: (name, ruleCount) =>
      ruleCount > 0
        ? `Ran "${name}" (${ruleCount} matching rule${ruleCount === 1 ? '' : 's'})`
        : `Ran "${name}"`,
    scheduleTestFailed: 'Failed to run schedule',
    webhookSaved: (name) => `Saved webhook target "${name}"`,
    webhookSaveFailed: 'Failed to save webhook target',
    webhookToggleFailed: 'Failed to toggle webhook target',
    webhookDeleted: 'Deleted webhook target',
    webhookDeleteFailed: 'Failed to delete webhook target',
    webhookTestSent: (name, httpStatus) =>
      httpStatus
        ? `Test message delivered to "${name}" (HTTP ${httpStatus})`
        : `Test message delivered to "${name}"`,
    webhookTestFailed: (name) => `Failed to send test message to "${name}"`,
    webhookDeliveriesCleared: 'Cleared outbound delivery log',
    osNotifPermGranted: 'Desktop notification permission granted',
    osNotifPermDenied:
      'Notification permission denied. Enable it in System Settings → Notifications → Pulse Hub',
    osNotifPermUnknown:
      'Could not verify permission directly; click Send Test Notification to confirm',
    osNotifTestSent: 'Test desktop notification sent',
    osNotifTestSentMuted: 'Test notification sent (global mute is active for live events)',
    osNotifTestPreview:
      'Simulated test alert in browser preview; native OS banners run in the desktop app',
    osNotifTestFailed: 'Failed to send test desktop notification',
    agentRecycled: 'Released background AI assistant resources',
    alwaysOnTopEnabled: 'Enabled Always on Top',
    alwaysOnTopDisabled: 'Disabled Always on Top',
    framelessEnabled: 'Enabled Frameless Glass',
    framelessDisabled: 'Restored standard window frame',
    edgeUpdated: (edgeLabel) => `Updated ${edgeLabel} settings`,
    hotkeyUpdated: 'Updated global shortcut',
    desktopUpdateFailed: 'Failed to update desktop settings',
    localeUpdated: (localeName) => `Switched language to ${localeName}`,
    secretNameValueRequired: 'Secret key and value cannot be empty',
    secretPreviewSaved: (key) => `Recorded secret "${key}" (preview mode)`,
    secretSaved: (key) => `Encrypted & saved secret "${key}"`,
    loadCanvasFailed: 'Failed to load workspace',
    loadCardsFailed: 'Failed to load widgets',
    switchedCanvas: (name) => `Switched to canvas: ${name}`,
    switchCanvasFailed: 'Failed to switch canvas',
    createdCanvas: (name) => `Created canvas "${name}"`,
    createCanvasFailed: 'Failed to create canvas',
    renamedCanvas: (name) => `Renamed canvas to "${name}"`,
    renameCanvasFailed: 'Failed to rename canvas',
    deletedCanvas: (name) => `Deleted canvas "${name}"`,
    deleteCanvasConfirm: (name) => `Delete canvas "${name}"? (Installed widget packages are preserved)`,
    deleteCanvasFailed: 'Failed to delete canvas',
    addCardFailed: 'Failed to add widget',
    removedCardFromCanvas: 'Removed widget from canvas',
    removeCardFailed: 'Failed to remove widget',
    installedExampleCard: (name) => `Added widget "${name}"`,
    installFailed: 'Failed to add widget',
    installedBatchCards: (count) => `Added ${count} widgets`,
    batchInstallFailed: 'Failed to add widgets',
    arrangedLayout: (strategy) => `Arranged canvas using ${strategy} layout`,
    arrangeLayoutFailed: 'Failed to auto-arrange layout',
    savedWidgetConfig: (name) => `Saved settings for "${name}"`,
    saveConfigFailed: 'Failed to save widget settings',
    publishedToBus: (label) => `Sent "${label}"`,
    actionSucceeded: (label, summary) => `Action "${label}" completed${summary}`,
    actionFailed: (label) => `Action "${label}" could not finish`,
    exportPreviewUnsupported: 'Exporting widget packages is not supported in browser preview mode',
    exportedPackage: (path) => `Exported widget package: ${path}`,
    exportFailed: 'Failed to export widget package',
    deleteWidgetConfirm: (name) => `Delete widget "${name}" and its local data?`,
    deletedWidget: (name) => `Deleted widget "${name}"`,
    removedPreviewWidget: (name) => `Removed widget "${name}"`,
    deleteFailed: 'Failed to delete widget',
    removedWidgetFromCanvas: (name) => `Removed from canvas: ${name}`,
    initBusFailed: 'App initialization failed',
    sentTestPushPreview: 'Sent test data (preview mode)',
    sentTestPush: 'Sent test data',
    restoredCenterWindow: 'Restored centered window view',
    previewedEdgeDrawer: (edgeLabel, sizePercent, canvasName) =>
      `Previewed ${edgeLabel} (${sizePercent}%) with canvas "${canvasName}"`,
    edgeSummonFailed: 'Failed to summon edge drawer',
    edgeResizeFailed: 'Failed to resize edge drawer',
    acpSessionsLoadFailed: 'Failed to load session cards',
    acpSessionsAutoResumed: (count) =>
      count === 1
        ? 'Auto-resumed 1 interrupted AI session'
        : `Auto-resumed ${count} interrupted AI sessions`,
    acpSessionCreated: (engineLabel, dirName) =>
      `Created ${engineLabel} session card (${dirName})`,
    acpSessionCreateFailed: 'Failed to create session card',
    acpCancelFailed: 'Failed to cancel execution',
    acpPermissionFailed: 'Failed to submit permission decision',
    acpDeleteFailed: 'Failed to delete session card',
    acpSessionArchived: (title) => `Archived "${title}" to session history`,
    acpSessionArchivedWithArtifacts: (title, count) =>
      count === 1
        ? `Archived "${title}" and 1 linked deliverable`
        : `Archived "${title}" and ${count} linked deliverables`,
    acpSessionDeletedWithArtifacts: (title, action, count) =>
      action === 'archive'
        ? count === 1
          ? `Deleted "${title}" and archived 1 linked deliverable`
          : `Deleted "${title}" and archived ${count} linked deliverables`
        : count === 1
          ? `Deleted "${title}" and 1 linked deliverable`
          : `Deleted "${title}" and ${count} linked deliverables`,
    acpSessionRestored: (title) => `Restored "${title}" to canvas`,
    acpBatchArchived: (sessions, artifacts) =>
      artifacts > 0
        ? `Archived ${sessions} completed sessions and ${artifacts} linked cards`
        : `Archived ${sessions} completed sessions`,
    acpBatchArchivedWithSkipped: (sessions, artifacts, skippedRunning) =>
      artifacts > 0
        ? `Archived ${sessions} sessions & ${artifacts} cards (safely skipped ${skippedRunning} active)`
        : `Archived ${sessions} sessions (safely skipped ${skippedRunning} active)`,
    acpBatchArchiveEmpty: 'No completed sessions archived (active tasks were kept safely)',
    acpBatchArchiveFailed: 'Failed to batch archive sessions',
    acpSessionArtifactsGathered: (count) =>
      count === 1
        ? 'Gathered 1 linked card beside this session'
        : `Gathered ${count} linked cards beside this session`,
    acpSessionArtifactsGatherEmpty: 'No visible linked cards to gather on this canvas',
    acpSessionArtifactsGatherFailed: 'Failed to gather linked cards',
    artifactArchived: (title) => `Archived "${title}"`,
    artifactArchiveFailed: 'Failed to archive deliverable',
    artifactRestored: (title) => `Restored "${title}" to canvas`,
    artifactRestoreFailed: 'Failed to restore deliverable',
    archivedArtifactsCleared: (count) =>
      count === 1 ? 'Cleared 1 archived deliverable' : `Cleared ${count} archived deliverables`,
    archivedArtifactsClearFailed: 'Failed to clear archived deliverables',
    acpSessionModelUnsupported: 'Live model switching is unavailable for this assistant',
    acpSessionThoughtLevelUnsupported:
      'Live thinking intensity switching is unavailable for this assistant',
    acpBrowsePreviewUnsupported:
      'Enter a folder path directly in browser preview, or use the desktop app for the native folder picker',
    acpAttachmentFailed: 'Failed to add attachment',
    cardAiCompleted: (label) => `"${label}" completed and applied to card`,
    cardAiFailed: (label) => `"${label}" failed`,
    cardAiCancelled: (label) => `Cancelled "${label}"`,
    cardAiValidationFailed: 'Invalid AI action configuration',
    cardAiCopied: 'Copied AI result to clipboard',
    cardAiCopyManual: 'Select and copy the text manually',
    cardAiAdoptFailed: 'Failed to apply result',
    cardAiAdopted: (label) => `Adopted "${label}" into widget`,
    aiReadAllowed: (name) => `Allowed external AI read for "${name}"`,
    aiReadBlocked: (name) => `Blocked external AI read for "${name}"`,
    aiReadUpdateFailed: 'Failed to update AI sharing setting',
    aiRunnerNotReady: 'AI action executor is not ready yet',
    artifactLiveActivated: (name) => `Enabled live refresh for "${name}"`,
    artifactLiveActivateFailed: 'Failed to enable live refresh',
    artifactLivePaused: (name) => `Paused live refresh for "${name}"`,
    artifactLivePauseFailed: 'Failed to pause live refresh',
    artifactLiveRefreshed: (name) => `Refreshed "${name}"`,
    artifactLiveRefreshFailed: 'Failed to refresh card',
    artifactFeedbackEnabled: (name) => `Resumed auto-feedback for "${name}"`,
    artifactFeedbackPaused: (name) => `Paused auto-feedback for "${name}" (monitoring stays active)`,
    artifactFeedbackToggleFailed: 'Failed to update auto-feedback state',
    artifactPromoted: (name) => `Promoted "${name}" to a permanent widget`,
    artifactPromoteFailed: 'Failed to promote to permanent widget',
    artifactDeliveredOffscreen: (title) => `Delivered "${title}"`,
    artifactDeliveredOtherCanvas: (title, canvasName) => `Delivered "${title}" on "${canvasName}"`,
    artifactDeliveredBurst: (latestTitle, count) => `Delivered "${latestTitle}" (+${count - 1} more)`,
    artifactDeliveredLocateBtn: 'Locate',
    artifactDeliveredLocateAria: (title) => `Locate "${title}"`,
  },
};
