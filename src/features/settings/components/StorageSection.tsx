import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { StorageCompactMode, StorageStatsDto } from '@contracts';
import { compactToolHistory, getStorageStats } from '@platform/api';
import { useConfirmDialog } from '@shared/hooks/useConfirmDialog';
import { useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { formatErrorFeedback } from '@shared/lib/errorFeedback';
import { ConfirmModal } from '@shared/ui/ConfirmModal';
import { CollapsibleDetails } from '@shared/ui/InfoTip';
import { formatStorageBytes } from '../model/storageFormat';
import './storage-section.css';

const DEFAULT_ARCHIVE_DAYS = 7;

export interface StorageSectionProps {
  developerMode?: boolean;
  onNotify: (msg: string) => void;
}

export const StorageSection: React.FC<StorageSectionProps> = ({ developerMode, onNotify }) => {
  const { resolvedLocale, t } = useI18n();
  const st = t.storageSection;
  const isDevMode = useDeveloperMode(developerMode);
  const confirmDialog = useConfirmDialog();

  const [stats, setStats] = useState<StorageStatsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [compacting, setCompacting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const next = await getStorageStats();
      setStats(next);
    } catch (err) {
      const feedback = formatErrorFeedback(st.loadErrorSummary, err, undefined, resolvedLocale);
      setErrorMsg(
        isDevMode && feedback.technicalDetails ? feedback.technicalDetails : feedback.summary,
      );
    } finally {
      setLoading(false);
    }
  }, [isDevMode, resolvedLocale, st.loadErrorSummary]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    void getStorageStats()
      .then((next) => {
        if (!cancelled) {
          setStats(next);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const feedback = formatErrorFeedback(st.loadErrorSummary, err, undefined, resolvedLocale);
          setErrorMsg(
            isDevMode && feedback.technicalDetails ? feedback.technicalDetails : feedback.summary,
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isDevMode, resolvedLocale, st.loadErrorSummary]);

  const oversizedCount = stats?.oversizedToolItemCount ?? 0;
  const oversizedReclaimableBytes = stats?.estimatedReclaimableBytes ?? 0;
  const deepCount = stats?.deepCompactToolItemCount ?? 0;
  const deepReclaimableBytes = stats?.deepEstimatedReclaimableBytes ?? 0;
  const archiveDays = stats?.archiveOlderThanDays ?? DEFAULT_ARCHIVE_DAYS;

  const hasStandardReclaimable =
    stats !== null && (oversizedCount > 0 || oversizedReclaimableBytes > 0);
  const hasDeepReclaimable = stats !== null && (deepCount > 0 || deepReclaimableBytes > 0);

  const reclaimableLabel = formatStorageBytes(oversizedReclaimableBytes);
  const deepReclaimableLabel = formatStorageBytes(deepReclaimableBytes);
  const totalLabel = formatStorageBytes(stats?.totalBytes ?? 0);

  const handleRequestCompact = (mode: StorageCompactMode) => {
    if (!stats || compacting || loading) return;
    const isDeep = mode === 'deep_archived';
    void confirmDialog.requestConfirm({
      title: isDeep ? st.deepConfirmTitle : st.confirmTitle,
      message: isDeep ? st.deepConfirmMessage(archiveDays) : st.confirmMessage,
      detail: isDeep
        ? st.deepConfirmDetail(deepCount, deepReclaimableLabel)
        : st.confirmDetail(oversizedCount, reclaimableLabel),
      confirmLabel: isDeep ? st.deepConfirmAction : st.confirmAction,
      busyLabel: st.confirmBusy,
      tone: 'default',
      onConfirm: async () => {
        setCompacting(true);
        setErrorMsg(null);
        try {
          const result = await compactToolHistory({
            mode,
            archiveOlderThanDays: isDeep ? archiveDays : undefined,
          });
          const refreshed = await getStorageStats();
          setStats(refreshed);
          if (result.reclaimedBytes > 0) {
            onNotify(
              st.toastReclaimed(formatStorageBytes(result.reclaimedBytes), result.trimmedToolItems),
            );
          } else {
            onNotify(st.toastCleanNoChange(result.trimmedToolItems));
          }
        } catch (err) {
          const feedback = formatErrorFeedback(
            st.compactErrorSummary,
            err,
            undefined,
            resolvedLocale,
          );
          setErrorMsg(
            isDevMode && feedback.technicalDetails ? feedback.technicalDetails : feedback.summary,
          );
          onNotify(
            `${feedback.summary}${resolvedLocale === 'zh-CN' ? '：' : ': '}${feedback.suggestion}`,
          );
        } finally {
          setCompacting(false);
        }
      },
    });
  };

  const confirmModalElement = (
    <div onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
      <ConfirmModal
        dialog={confirmDialog.dialog}
        busy={confirmDialog.busy}
        onConfirm={confirmDialog.handleConfirm}
        onCancel={confirmDialog.handleCancel}
      />
    </div>
  );

  return (
    <div className="settings-section-box" data-testid="settings-storage-section">
      <div className="token-inspector-title">{st.sectionTitle}</div>
      <p className="modal-hint">{st.description}</p>

      <div className="storage-summary-card">
        <div className="storage-summary-header">
          <div className="storage-summary-copy">
            <div className="storage-summary-headline" data-testid="storage-usage-summary">
              {loading && !stats ? (
                <span>{st.loadingText}</span>
              ) : stats ? (
                <>
                  <span>
                    {st.usageLabel}
                    {resolvedLocale === 'zh-CN' ? '：' : ': '}
                    <span className="storage-size-value">{totalLabel}</span>
                  </span>
                  {!hasStandardReclaimable && !hasDeepReclaimable && (
                    <span className="storage-clean-pill" data-testid="storage-all-clean-pill">
                      {st.allCleanHint}
                    </span>
                  )}
                </>
              ) : (
                <span>{st.loadErrorSummary}</span>
              )}
            </div>
          </div>

          <div className="storage-summary-actions">
            <button
              type="button"
              className="ghost-btn"
              data-testid="storage-refresh-btn"
              disabled={loading || compacting}
              onClick={() => void loadStats()}
            >
              {st.refreshBtn}
            </button>
          </div>
        </div>

        {stats && (
          <div className="storage-tier-list">
            <div className="storage-tier-row" data-testid="storage-tier-oversized">
              <div className="storage-tier-copy">
                <div className="storage-tier-title-line">
                  <span className="storage-tier-title">{st.oversizedTitle}</span>
                  {hasStandardReclaimable ? (
                    <span className="storage-reclaim-pill" data-testid="storage-reclaimable-pill">
                      {st.reclaimableHint(reclaimableLabel)}
                    </span>
                  ) : (
                    <span className="storage-clean-pill" data-testid="storage-clean-pill">
                      {st.oversizedCleanHint}
                    </span>
                  )}
                </div>
                {hasStandardReclaimable && (
                  <div className="storage-summary-desc" data-testid="storage-oversized-hint">
                    {st.oversizedCountHint(oversizedCount)}
                  </div>
                )}
              </div>

              <div className="storage-summary-actions">
                <button
                  type="button"
                  className={
                    hasStandardReclaimable && !hasDeepReclaimable ? 'primary-btn' : 'ghost-btn'
                  }
                  data-testid="storage-compact-btn"
                  disabled={loading || compacting || !hasStandardReclaimable}
                  onClick={() => handleRequestCompact('oversized_only')}
                >
                  {compacting ? st.cleaningBtn : st.cleanBtn}
                </button>
              </div>
            </div>

            <div className="storage-tier-row" data-testid="storage-tier-deep">
              <div className="storage-tier-copy">
                <div className="storage-tier-title-line">
                  <span className="storage-tier-title">{st.deepTitle}</span>
                  {hasDeepReclaimable ? (
                    <span
                      className="storage-reclaim-pill storage-reclaim-pill-deep"
                      data-testid="storage-deep-reclaimable-pill"
                    >
                      {st.deepReclaimableHint(deepReclaimableLabel)}
                    </span>
                  ) : (
                    <span className="storage-clean-pill" data-testid="storage-deep-clean-pill">
                      {st.deepCleanHint}
                    </span>
                  )}
                </div>
                {hasDeepReclaimable && (
                  <div className="storage-summary-desc" data-testid="storage-deep-hint">
                    {st.deepCountHint(deepCount, archiveDays)}
                  </div>
                )}
              </div>

              <div className="storage-summary-actions">
                <button
                  type="button"
                  className="primary-btn"
                  data-testid="storage-deep-compact-btn"
                  disabled={loading || compacting || !hasDeepReclaimable}
                  onClick={() => handleRequestCompact('deep_archived')}
                >
                  {compacting ? st.cleaningBtn : st.deepCleanBtn}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="canvas-card-error" data-testid="storage-error-banner">
          {errorMsg}
        </div>
      )}

      {isDevMode && stats && (
        <CollapsibleDetails summary={st.devDetailsSummary} defaultOpen>
          <div className="storage-dev-metrics" data-testid="storage-dev-metrics">
            <div className="storage-dev-metric-row">
              <span>{st.devDbSizeLabel}</span>
              <code>{formatStorageBytes(stats.dbBytes)}</code>
            </div>
            <div className="storage-dev-metric-row">
              <span>{st.devWalSizeLabel}</span>
              <code>{formatStorageBytes(stats.walBytes)}</code>
            </div>
            <div className="storage-dev-metric-row">
              <span>{st.devToolCountLabel}</span>
              <code>{stats.toolItemCount}</code>
            </div>
            <div className="storage-dev-metric-row">
              <span>{st.devOversizedCountLabel}</span>
              <code>{stats.oversizedToolItemCount}</code>
            </div>
            <div className="storage-dev-metric-row">
              <span>{st.devDeepCountLabel(archiveDays)}</span>
              <code>{deepCount}</code>
            </div>
            <div className="storage-dev-metric-row">
              <span>{st.devDeepReclaimableLabel}</span>
              <code>{deepReclaimableLabel}</code>
            </div>
          </div>
        </CollapsibleDetails>
      )}

      {confirmDialog.dialog &&
        (typeof document !== 'undefined'
          ? createPortal(confirmModalElement, document.body)
          : confirmModalElement)}
    </div>
  );
};
