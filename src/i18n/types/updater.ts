export interface UpdaterLocaleMessages {
  updater: {
    hudNewVersionPill: (version: string) => string;
    hudNewVersionTitle: (version: string) => string;
    hudDownloadingPill: (percent: number | null) => string;
    hudDownloadingTitle: string;
    hudReadyPill: string;
    hudReadyTitle: (version: string) => string;

    modalTitleAvailable: string;
    modalTitleDownloading: string;
    modalTitleReady: string;
    modalTitleUpToDate: string;
    modalTitleChecking: string;
    modalTitleError: string;
    modalCloseAria: string;
    versionTransition: (current: string, next: string) => string;
    currentVersionLabel: (version: string) => string;
    publishedAtLabel: (dateText: string) => string;
    notesSectionTitle: string;
    notesFallback: string;
    checkingMessage: string;
    upToDateMessage: (version: string) => string;

    downloadingLabel: string;
    downloadingUnknownSize: (downloadedText: string) => string;
    downloadingProgressText: (downloadedText: string, totalText: string, percent: number) => string;
    downloadingHint: string;
    hideWhileDownloadingBtn: string;

    manualDownloadNotice: string;
    updateNowBtn: string;
    downloadOnGithubBtn: string;
    remindLaterBtn: string;
    skipVersionBtn: string;
    retryCheckBtn: string;
    recheckBtn: string;

    readyBannerTitle: string;
    readyBannerDesc: string;
    activeSessionsWarningTitle: string;
    activeSessionsWarningBody: (count: number) => string;
    activeSessionsConfirmPrompt: (count: number) => string;
    restartNowBtn: string;
    confirmRestartBtn: string;
    restartLaterBtn: string;

    errorCheckSummary: string;
    errorDownloadSummary: string;
    errorFallbackSuggestion: string;
    technicalDetailsSummary: string;
    copyDetailsBtn: string;
    copiedDetailsBtn: string;
    devEndpointLabel: string;
    devSignatureStatusLabel: string;
    devSignatureConfigured: string;
    devSignatureFallback: string;
    devSignatureReleaseFallback: string;

    settingsSectionTitle: string;
    aboutTagline: string;
    aboutRuntimeDesktop: string;
    aboutRuntimePreview: string;
    settingsCurrentVersion: (version: string) => string;
    settingsStatusUpToDate: string;
    settingsStatusChecking: string;
    settingsStatusAvailable: (version: string) => string;
    settingsStatusDownloading: (percent: number | null) => string;
    settingsStatusReady: string;
    settingsStatusError: string;
    settingsStatusPreview: string;
    settingsCheckBtn: string;
    settingsViewUpdateBtn: string;
    settingsStartupToggleTitle: string;
    settingsStartupToggleDesc: string;
    settingsSkippedNote: (version: string) => string;
    settingsClearSkipBtn: string;
    settingsPreviewHint: string;

    toastUpToDate: (version: string) => string;
    toastVersionSkipped: (version: string) => string;
    toastSkipCleared: string;
    toastPreviewUnavailable: string;
    toastCheckFailed: string;
    toastDownloadFailed: string;
    toastRestartFailed: string;
  };
}
