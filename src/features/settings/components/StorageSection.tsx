import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { StorageStatsDto } from '@contracts';
import { compactToolHistory, getStorageStats } from '@platform/api';
import { useConfirmDialog } from '@shared/hooks/useConfirmDialog';
import { useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { formatErrorFeedback } from '@shared/lib/errorFeedback';
import { ConfirmModal } from '@shared/ui/ConfirmModal';
import { CollapsibleDetails } from '@shared/ui/InfoTip';
import { formatStorageBytes } from '../model/storageFormat';
import './storage-section.css';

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
      setErrorMsg(isDevMode && feedback.technicalDetails ? feedback.technicalDetails : feedback.summary);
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

  const hasReclaimable =
    stats !== null && (stats.oversizedToolItemCount > 0 || stats.estimatedReclaimableBytes > 0);
  const reclaimableLabel = formatStorageBytes(stats?.estimatedReclaimableBytes ?? 0);
  const totalLabel = formatStorageBytes(stats?.totalBytes ?? 0);

  const handleRequestCompact = () => {
    if (!stats || compacting || loading) return;
    void confirmDialog.requestConfirm({
      title: st.confirmTitle,
      message: st.confirmMessage,
      detail: st.confirmDetail(stats.oversizedToolItemCount, reclaimableLabel),
      confirmLabel: st.confirmAction,
      busyLabel: st.confirmBusy,
      tone: 'default',
      onConfirm: async () => {
        setCompacting(true);
        setErrorMsg(null);
        try {
          const result = await compactToolHistory();
          const refreshed = await getStorageStats();
          setStats(refreshed);
          if (result.reclaimedBytes > 0) {
            onNotify(st.toastReclaimed(formatStorageBytes(result.reclaimedBytes), result.trimmedToolItems));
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
          onNotify(`${feedback.summary}${resolvedLocale === 'zh-CN' ? '：' : ': '}${feedback.suggestion}`);
        } finally {
          setCompacting(false);
        }
      },
    });
  };

  const confirmModalElement = (
    <div
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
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
                {hasReclaimable ? (
                  <span className="storage-reclaim-pill" data-testid="storage-reclaimable-pill">
                    {st.reclaimableHint(reclaimableLabel)}
                  </span>
                ) : (
                  <span className="storage-clean-pill" data-testid="storage-clean-pill">
                    {st.allCleanHint}
                  </span>
                )}
              </>
            ) : (
              <span>{st.loadErrorSummary}</span>
            )}
          </div>

          {stats && hasReclaimable && (
            <div className="storage-summary-desc" data-testid="storage-oversized-hint">
              {st.oversizedCountHint(stats.oversizedToolItemCount)}
            </div>
          )}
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
          <button
            type="button"
            className="primary-btn"
            data-testid="storage-compact-btn"
            disabled={loading || compacting || !hasReclaimable}
            onClick={handleRequestCompact}
          >
            {compacting ? st.cleaningBtn : st.cleanBtn}
          </button>
        </div>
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
