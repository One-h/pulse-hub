import React, { useMemo, useState } from 'react';
import type { RendererKind, WidgetPackage } from '../generated/protocol';
import { useI18n } from '../i18n';
import { getBuiltinWidgetCatalog, type BuiltinWidgetEntry } from '../widgets/builtinCatalog';

interface WidgetGalleryProps {
  installedIds: Set<string>;
  busyId: string | null;
  onInstallWidget: (pkg: WidgetPackage) => Promise<void>;
  onInstallAll: (pkgs: WidgetPackage[]) => Promise<void>;
  onRemoveWidget: (widgetId: string) => Promise<void>;
}

type RendererFilter = 'all' | RendererKind;

export const WidgetGallery: React.FC<WidgetGalleryProps> = ({
  installedIds,
  busyId,
  onInstallWidget,
  onInstallAll,
  onRemoveWidget,
}) => {
  const { resolvedLocale, t } = useI18n();
  const wg = t.widgetGallery;
  const [filter, setFilter] = useState<RendererFilter>('all');

  const catalogEntries = useMemo(
    () => getBuiltinWidgetCatalog(resolvedLocale),
    [resolvedLocale],
  );

  const missingPackages = useMemo(
    () =>
      catalogEntries
        .filter((entry) => !installedIds.has(entry.id))
        .map((entry) => entry.package),
    [catalogEntries, installedIds],
  );

  const rendererCounts = useMemo(() => {
    const counts: Record<RendererKind, number> = {
      'canvas-worker': 0,
      svg: 0,
      schema: 0,
      'html-sandbox': 0,
    };
    for (const entry of catalogEntries) {
      counts[entry.package.manifest.renderer] += 1;
    }
    return counts;
  }, [catalogEntries]);

  const visibleEntries = useMemo(() => {
    if (filter === 'all') return catalogEntries;
    return catalogEntries.filter((entry) => entry.package.manifest.renderer === filter);
  }, [catalogEntries, filter]);

  const renderPermissionNotice = (entry: BuiltinWidgetEntry) => {
    const { network, commands = [] } = entry.package.manifest.permissions;
    if (commands.length > 0) {
      return (
        <div className="gallery-perm gallery-perm-warn">
          <span>{wg.cmdWhitelistPrefix(commands.join(', '))}</span>
        </div>
      );
    }
    if (network.length > 0) {
      return (
        <div className="gallery-perm gallery-perm-net">
          <span>{wg.netWhitelistPrefix(network.join(', '))}</span>
        </div>
      );
    }
    return (
      <div className="gallery-perm gallery-perm-safe">
        <span>{wg.zeroPerms}</span>
      </div>
    );
  };

  return (
    <div className="settings-stack">
      <div className="gallery-toolbar">
        <div className="gallery-filter-row">
          {(
            [
              ['all', wg.allCategory(catalogEntries.length)],
              ['canvas-worker', `canvas-worker (${rendererCounts['canvas-worker']})`],
              ['svg', `svg (${rendererCounts.svg})`],
              ['schema', `schema (${rendererCounts.schema})`],
              ['html-sandbox', `html-sandbox (${rendererCounts['html-sandbox']})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`chip-btn ${filter === key ? 'chip-btn-active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          data-testid="gallery-install-all-btn"
          className="primary-btn"
          disabled={missingPackages.length === 0 || busyId !== null}
          onClick={() => void onInstallAll(missingPackages)}
        >
          {missingPackages.length === 0
            ? wg.allInstalled
            : busyId === '__all__'
              ? t.common.installing
              : wg.installAll(missingPackages.length)}
        </button>
      </div>

      <div className="gallery-grid">
        {visibleEntries.map((entry) => {
          const isInstalled = installedIds.has(entry.id);
          const { manifest } = entry.package;
          const requiresApproval =
            manifest.permissions.network.length > 0 ||
            (manifest.permissions.commands?.length ?? 0) > 0;
          const isBusy = busyId === entry.id || busyId === '__all__';

          return (
            <div
              key={entry.id}
              data-widget-gallery-card={entry.id}
              className={`gallery-card ${isInstalled ? 'gallery-card-installed' : ''}`}
            >
              <div className="gallery-card-top">
                <div className="gallery-card-title-group">
                  <span className="gallery-card-name">{entry.title}</span>
                  <span className="gallery-card-id">{manifest.id}</span>
                </div>
                <span className={`widget-kind-tag widget-kind-${manifest.renderer}`}>
                  {manifest.renderer}
                </span>
              </div>

              <p className="gallery-card-desc">{entry.description}</p>

              {entry.highlights && entry.highlights.length > 0 && (
                <div className="gallery-highlights-row">
                  {entry.highlights.map((item) => (
                    <span key={item} className="gallery-highlight-pill">
                      {item}
                    </span>
                  ))}
                </div>
              )}

              <div className="gallery-meta-row">
                <span className="gallery-meta-chip">{entry.sourceSummary}</span>
                <span className="gallery-meta-chip">
                  {manifest.defaultSize.w}×{manifest.defaultSize.h}
                </span>
              </div>

              <div className="gallery-token-note" title={entry.tokenNotes}>
                {entry.tokenNotes}
              </div>

              {renderPermissionNotice(entry)}

              <div className="gallery-card-footer">
                {isInstalled ? (
                  <>
                    <span className="gallery-installed-pill">{wg.onCanvasPill}</span>
                    <button
                      type="button"
                      className="ghost-btn gallery-action-btn"
                      disabled={isBusy}
                      onClick={() => void onRemoveWidget(entry.id)}
                    >
                      {wg.removeFromCanvas}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="primary-btn gallery-action-btn"
                    disabled={isBusy}
                    onClick={() => void onInstallWidget(entry.package)}
                  >
                    {isBusy
                      ? t.common.installing
                      : requiresApproval
                        ? wg.approveAndInstall
                        : wg.quickInstall}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
