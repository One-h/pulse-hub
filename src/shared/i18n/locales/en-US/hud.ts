import type { HudLocaleMessages } from '../../types/hud';

export const enUSHud: HudLocaleMessages = {
  hudAcpStatus: {
    capsuleTitleIdle: 'All AI sessions are idle — click to browse across canvases',
    capsuleTitleActive: (summary) => `AI sessions overview: ${summary} (click to open)`,
    capsuleTitleNoSessions: 'No active AI sessions — click for details',
    capsuleAria: 'Global AI sessions status overview',
    idleCountLabel: (count) => `${count} idle`,
    waitingShort: (count) => `Waiting ${count}`,
    errorShort: (count) => `Error ${count}`,
    runningShort: (count) => `Running ${count}`,
    unreadShort: (count) => `Done ${count}`,
    popoverAria: 'Cross-canvas AI sessions status panel',
    popoverHeading: 'Session Status',
    scopeAllTab: 'All Canvases',
    scopeCurrentTab: 'Current Canvas',
    pendingApprovalBadge: (count) => (count > 1 ? `Confirm (${count})` : 'Confirm'),
    currentCanvasTag: 'Current',
    focusActionLabel: 'Focus',
    focusActionTitle: 'Jump to session and open Focus View (or Shift / Cmd+Click row)',
    rowLocateTitle: (canvasName) =>
      `Click to locate session on "${canvasName}" (Shift/Cmd+Click for Focus View)`,
    idleGroupToggle: (count) => `Idle sessions (${count})`,
    emptyAllTitle: 'No active AI sessions',
    emptyAllHint: 'Create a session card to track progress across all canvases here.',
    emptyCurrentTitle: 'No active sessions on this canvas',
    emptyCurrentHint: 'Switch to "All Canvases" to inspect sessions on other canvases.',
    emptySummaryFallback: 'Ready for instructions',
    permissionSummaryPrefix: (title) => `Approval needed: ${title}`,
    toolSummaryPrefix: (title) => `Running: ${title}`,
  },
};
