import type { UpdaterLocaleMessages } from '../../types/updater';

export const enUSUpdater: UpdaterLocaleMessages = {
  updater: {
    hudNewVersionPill: (version) => `v${version} available`,
    hudNewVersionTitle: (version) => `Pulse Hub v${version} is available. Click to view details.`,
    hudDownloadingPill: (percent) =>
      percent !== null ? `Updating ${Math.round(percent)}%` : 'Downloading…',
    hudDownloadingTitle: 'Downloading update package. Click to view progress.',
    hudReadyPill: 'Update ready',
    hudReadyTitle: (version) => `Pulse Hub v${version} is ready. Click to restart.`,

    modalTitleAvailable: 'Update Available',
    modalTitleDownloading: 'Downloading Update',
    modalTitleReady: 'Ready to Restart',
    modalTitleUpToDate: 'Up to Date',
    modalTitleChecking: 'Checking for Updates',
    modalTitleError: 'Update Check Failed',
    modalCloseAria: 'Close update dialog',
    versionTransition: (current, next) => `v${current} → v${next}`,
    currentVersionLabel: (version) => `Current version v${version}`,
    publishedAtLabel: (dateText) => `Released ${dateText}`,
    notesSectionTitle: 'Release Notes',
    notesFallback: 'This release includes stability and experience improvements.',
    checkingMessage: 'Checking for the latest release…',
    upToDateMessage: (version) => `You are already on the latest version (v${version}).`,

    downloadingLabel: 'Downloading and verifying package…',
    downloadingUnknownSize: (downloadedText) => `Downloaded ${downloadedText}`,
    downloadingProgressText: (downloadedText, totalText, percent) =>
      `${downloadedText} / ${totalText} · ${Math.round(percent)}%`,
    downloadingHint: 'Pulse Hub will wait for your confirmation before restarting.',
    hideWhileDownloadingBtn: 'Hide',

    manualDownloadNotice:
      'One-click install is unavailable for this release. Download the latest installer from GitHub.',
    updateNowBtn: 'Update Now',
    downloadOnGithubBtn: 'Download on GitHub',
    remindLaterBtn: 'Remind Later',
    skipVersionBtn: 'Skip Version',
    retryCheckBtn: 'Retry',
    recheckBtn: 'Check Again',

    readyBannerTitle: 'Update Ready to Apply',
    readyBannerDesc: 'The new version has been verified. Restart Pulse Hub to finish updating.',
    activeSessionsWarningTitle: 'Active AI Sessions Running',
    activeSessionsWarningBody: (count) =>
      `${count} AI ${count === 1 ? 'session is' : 'sessions are'} currently running. Pulse Hub will try to resume them after restarting.`,
    activeSessionsConfirmPrompt: (count) =>
      `Restart now? This will interrupt ${count} active AI ${count === 1 ? 'session' : 'sessions'} and attempt to resume on reopen.`,
    restartNowBtn: 'Restart Now',
    confirmRestartBtn: 'Confirm Restart',
    restartLaterBtn: 'Restart Later',

    errorCheckSummary: 'Unable to check for updates',
    errorDownloadSummary: 'Failed to download or install update',
    errorFallbackSuggestion:
      'Check your network connection and retry, or download the latest release from GitHub.',
    technicalDetailsSummary: 'Technical details',
    copyDetailsBtn: 'Copy details',
    copiedDetailsBtn: 'Copied',
    devEndpointLabel: 'Update endpoint',
    devSignatureStatusLabel: 'Signature verification',
    devSignatureConfigured: 'Signed in-app install enabled',
    devSignatureFallback: 'No signing key configured (GitHub Releases read-only check)',
    devSignatureReleaseFallback:
      'Signing key configured (release manifest unavailable; read-only fallback)',

    settingsSectionTitle: 'Version & Updates',
    aboutTagline: 'Lightweight desktop live canvas & local AI workspace',
    aboutRuntimeDesktop: 'Desktop App',
    aboutRuntimePreview: 'Browser Preview',
    settingsCurrentVersion: (version) => `Current version v${version}`,
    settingsStatusUpToDate: 'Up to date',
    settingsStatusChecking: 'Checking…',
    settingsStatusAvailable: (version) => `v${version} available`,
    settingsStatusDownloading: (percent) =>
      percent !== null ? `Downloading ${Math.round(percent)}%` : 'Downloading…',
    settingsStatusReady: 'Restart required',
    settingsStatusError: 'Check failed',
    settingsStatusPreview: 'Desktop only',
    settingsCheckBtn: 'Check for Updates',
    settingsViewUpdateBtn: 'View Update',
    settingsStartupToggleTitle: 'Notify on new versions',
    settingsStartupToggleDesc:
      'Silently check on startup and show a subtle badge. Never downloads or restarts automatically.',
    settingsSkippedNote: (version) => `Skipped notifications for v${version}`,
    settingsClearSkipBtn: 'Restore',
    settingsPreviewHint:
      'Browser preview only displays version info. Use the desktop app to check and install updates.',

    toastUpToDate: (version) => `Pulse Hub v${version} is up to date`,
    toastVersionSkipped: (version) => `Skipped notifications for v${version}`,
    toastSkipCleared: 'Update notifications restored',
    toastPreviewUnavailable: 'Update checks are available in the Pulse Hub desktop app',
    toastCheckFailed: 'Failed to check for updates',
    toastDownloadFailed: 'Failed to download update',
    toastRestartFailed: 'Failed to restart app',
  },
};
