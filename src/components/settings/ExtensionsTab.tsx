import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { WidgetPackage } from '../../generated/protocol';
import { describeArtifactLiveProposal } from '../../canvas-runtime/artifactDeliverables';
import { resolveWidgetName, useI18n } from '../../i18n';
import { useDeveloperMode } from '../../theme/developerMode';
import { formatErrorFeedback } from '../../theme/errorFeedback';
import { formatWidgetPermissionNotice } from '../../theme/uiCopy';
import { CollapsibleDetails, InfoTip } from '../ui/InfoTip';
import { SharedResolversSection } from './SharedResolversSection';
import type { SettingsTabContext } from './types';

export const ExtensionsTab: React.FC<SettingsTabContext> = ({
  runtime,
  desktopSettings,
  developerMode,
  bundles,
  sharedResolvers = [],
  onSaveSharedResolver,
  onDeleteSharedResolver,
  onResetSharedResolver,
  onTestSharedResolver,
  onPromoteWidgetResolver,
  onWidgetInstalled,
  onSecretsChanged,
  onNotify,
}) => {
  const { resolvedLocale, t } = useI18n();
  const ext = t.extensionsTab;
  const isDevMode = useDeveloperMode(developerMode);
  const [secretKeys, setSecretKeys] = useState<string[]>([]);
  const [keyName, setKeyName] = useState('');
  const [secretValue, setSecretValue] = useState('');

  const [pendingBytes, setPendingBytes] = useState<number[] | null>(null);
  const [previewPkg, setPreviewPkg] = useState<WidgetPackage | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadSecrets = useCallback(async () => {
    if (!runtime) return;
    try {
      const list = await invoke<string[]>('list_secret_keys');
      setSecretKeys(list);
    } catch {
      // Ignore outside Tauri
    }
  }, [runtime]);

  useEffect(() => {
    void loadSecrets();
  }, [loadSecrets]);

  const handleSaveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = keyName.trim();
    const v = secretValue.trim();
    if (!k || !v || !runtime) return;
    try {
      await invoke('set_secret', { key: k, value: v });
      setKeyName('');
      setSecretValue('');
      onNotify(ext.secretSavedToast(k));
      await loadSecrets();
      onSecretsChanged?.();
    } catch (err) {
      const fb = formatErrorFeedback(ext.secretSaveFailedSummary, err, undefined, resolvedLocale);
      onNotify(
        isDevMode && fb.technicalDetails
          ? `${fb.summary}: ${fb.technicalDetails}`
          : `${fb.summary} · ${fb.suggestion}`,
      );
    }
  };

  const handleDeleteSecret = async (k: string) => {
    if (!runtime) return;
    await invoke('delete_secret', { key: k });
    onNotify(ext.secretDeletedToast(k));
    await loadSecrets();
    onSecretsChanged?.();
  };

  const handleFileChange: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !runtime) return;
    setImportError(null);
    setPreviewPkg(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buf));
      const pkg = await invoke<WidgetPackage>('preview_widget_zip', { bytes });
      setPendingBytes(bytes);
      setPreviewPkg(pkg);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApproveInstall = async () => {
    if (!pendingBytes || !runtime) return;
    setBusy(true);
    try {
      await invoke('import_widget_zip', {
        bytes: pendingBytes,
        canvasId: desktopSettings.activeCanvasId,
      });
      setPendingBytes(null);
      setPreviewPkg(null);
      onWidgetInstalled();
      onNotify(ext.installedToast);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const previewPermission = previewPkg
    ? formatWidgetPermissionNotice(previewPkg.manifest, undefined, isDevMode, resolvedLocale)
    : null;
  const previewApproval = previewPkg
    ? describeArtifactLiveProposal(
        {
          sources: previewPkg.manifest.sources,
          resolvers: previewPkg.manifest.resolvers,
          permissions: previewPkg.manifest.permissions,
          actions: previewPkg.manifest.actions,
        },
        resolvedLocale,
        sharedResolvers,
      )
    : null;
  const previewNonGetSources = (previewApproval?.sources ?? []).filter((src) => src.isNonGet);
  const previewResolvers = previewApproval?.resolvers ?? [];
  const previewSharedResolvers = previewApproval?.sharedResolvers ?? [];

  return (
    <div className="settings-stack">
      {onSaveSharedResolver &&
        onDeleteSharedResolver &&
        onResetSharedResolver &&
        onTestSharedResolver && (
          <SharedResolversSection
            sharedResolvers={sharedResolvers}
            bundles={bundles}
            developerMode={developerMode}
            onSave={onSaveSharedResolver}
            onDelete={onDeleteSharedResolver}
            onReset={onResetSharedResolver}
            onTest={onTestSharedResolver}
            onPromoteFromCard={onPromoteWidgetResolver}
            onWidgetUpdated={onWidgetInstalled}
            onNotify={onNotify}
          />
        )}

      <div className="settings-section-box">
        <div className="token-inspector-title">
          {isDevMode ? ext.importTitleDev : ext.importTitle}
        </div>
        <input
          type="file"
          accept=".pulsewidget,.zip"
          disabled={!runtime}
          onChange={(e) => void handleFileChange(e)}
        />
        {importError && (
          <div className="canvas-card-error" title={isDevMode ? importError : undefined}>
            {isDevMode
              ? importError
              : formatErrorFeedback(ext.importFailedSummary, importError, undefined, resolvedLocale)
                  .summary}
          </div>
        )}
        {previewPkg && previewPermission && (
          <div className="import-preview">
            <div>
              <strong>{resolveWidgetName(previewPkg.manifest, resolvedLocale)}</strong>
              {isDevMode && <span> ({previewPkg.manifest.id})</span>}
            </div>
            <div>
              {ext.authorPrefix(previewPkg.manifest.author)}
              {isDevMode && ext.rendererSuffix(previewPkg.manifest.renderer)}
            </div>
            <div>
              {ext.permissionSummaryPrefix}
              {previewPermission.icon} {previewPermission.text}
            </div>
            {previewSharedResolvers.length > 0 && (
              <div data-testid="import-preview-shared-resolvers">
                <strong>{t.artifactCard.live.approvalSharedResolversHeading}</strong>
                {previewSharedResolvers.map((sr) => (
                  <div key={sr.id}>{sr.text}</div>
                ))}
              </div>
            )}
            {previewResolvers.length > 0 && (
              <div data-testid="import-preview-resolvers">
                <strong>{t.artifactCard.live.approvalResolversHeading}</strong>
                {previewResolvers.map((res) => (
                  <div key={res.id}>
                    {res.title}: {res.steps.map((s) => s.text).join(' → ')}
                  </div>
                ))}
              </div>
            )}
            {previewNonGetSources.length > 0 && (
              <div data-testid="import-preview-non-get-sources">
                {previewNonGetSources.map((src) => (
                  <div key={src.id}>
                    [{src.httpMethod}] {src.text}
                  </div>
                ))}
              </div>
            )}
            {isDevMode &&
              previewPkg.manifest.permissions.commands &&
              previewPkg.manifest.permissions.commands.length > 0 && (
                <div style={{ color: 'var(--ph-warning)' }}>
                  <strong>{ext.commandPermissionWarning}</strong>
                  {previewPkg.manifest.sources
                    .filter((s) => s.type === 'local_command' && s.command)
                    .map((s) => `${s.command} ${(s.args ?? []).join(' ')}`.trim())
                    .join(' | ') || previewPkg.manifest.permissions.commands.join(', ')}
                </div>
              )}
            <div className="btn-row">
              <button
                type="button"
                className="primary-btn"
                disabled={busy}
                onClick={() => void handleApproveInstall()}
              >
                {busy ? t.widgetGallery.addingBusy : ext.approveAndInstall}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="settings-section-box">
        <div className="token-inspector-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>{isDevMode ? ext.vaultTitleDev : ext.vaultTitle}</span>
          <InfoTip text={ext.vaultTip} />
        </div>
        <p className="modal-hint">{ext.vaultDesc}</p>
        {isDevMode && (
          <CollapsibleDetails summary={ext.vaultDevSummary}>
            {ext.vaultDescPrefix}
            <code>{'{{secret:key}}'}</code>
            {ext.vaultDescSuffix}
          </CollapsibleDetails>
        )}
        <form className="secret-form" onSubmit={(e) => void handleSaveSecret(e)}>
          <input
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            placeholder={ext.keyNamePlaceholder}
            disabled={!runtime}
          />
          <input
            type="password"
            value={secretValue}
            onChange={(e) => setSecretValue(e.target.value)}
            placeholder={ext.keyValuePlaceholder}
            disabled={!runtime}
          />
          <button
            type="submit"
            className="primary-btn"
            disabled={!runtime || !keyName.trim() || !secretValue.trim()}
          >
            {t.common.save}
          </button>
        </form>
        <div className="secret-list">
          {secretKeys.length === 0 ? (
            <div className="schema-empty">{ext.emptySecrets}</div>
          ) : (
            secretKeys.map((k) => (
              <div key={k} className="secret-row">
                {isDevMode ? <code>{`{{secret:${k}}}`}</code> : <span>🔒 {k}</span>}
                <button
                  type="button"
                  className="danger-btn"
                  onClick={() => void handleDeleteSecret(k)}
                >
                  {t.common.delete}
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
