import React, { useMemo, useState } from 'react';
import type { WidgetPackage } from '@contracts';
import { useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { formatWidgetPermissionNotice } from '@shared/i18n/uiCopy';
import {
  BUILTIN_WIDGET_CATEGORIES,
  getBuiltinWidgetCatalog,
  groupCatalogByCategory,
  type BuiltinWidgetCategory,
  type BuiltinWidgetEntry,
} from '../widgets/builtinCatalog';
import '../styles/widget-catalog-groups.css';

interface WidgetGalleryProps {
  installedIds: Set<string>;
  busyId: string | null;
  developerMode?: boolean;
  onInstallWidget: (pkg: WidgetPackage) => Promise<void>;
  onInstallAll: (pkgs: WidgetPackage[]) => Promise<void>;
  onRemoveWidget: (widgetId: string) => Promise<void>;
}

type CategoryFilter = 'all' | BuiltinWidgetCategory;

export const WidgetGallery: React.FC<WidgetGalleryProps> = ({
  installedIds,
  busyId,
  developerMode,
  onInstallWidget,
  onInstallAll,
  onRemoveWidget,
}) => {
  const { resolvedLocale, t } = useI18n();
  const wg = t.widgetGallery;
  const isDevMode = useDeveloperMode(developerMode);
  const [filter, setFilter] = useState<CategoryFilter>('all');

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

  const categoryCounts = useMemo(() => {
    const counts: Record<BuiltinWidgetCategory, number> = {
      dev: 0,
      monitoring: 0,
      productivity: 0,
    };
    for (const entry of catalogEntries) {
      counts[entry.category] += 1;
    }
    return counts;
  }, [catalogEntries]);

  const visibleGroups = useMemo(() => {
    if (filter === 'all') {
      return groupCatalogByCategory(catalogEntries);
    }
    const matching = catalogEntries.filter((entry) => entry.category === filter);
    return matching.length > 0 ? [{ category: filter, entries: matching }] : [];
  }, [catalogEntries, filter]);

  const renderPermissionNotice = (entry: BuiltinWidgetEntry) => {
    const notice = formatWidgetPermissionNotice(
      entry.package.manifest,
      entry.permissionSummary,
      isDevMode,
      resolvedLocale,
    );
    const toneClass =
      notice.tone === 'command'
        ? 'gallery-perm-warn'
        : notice.tone === 'network'
          ? 'gallery-perm-net'
          : 'gallery-perm-safe';
    return (
      <div className={`gallery-perm ${toneClass}`}>
        <span>
          {notice.icon} {notice.text}
        </span>
      </div>
    );
  };

  const renderGalleryCard = (entry: BuiltinWidgetEntry) => {
    const isInstalled = installedIds.has(entry.id);
    const { manifest } = entry.package;
    const requiresApproval =
      (manifest.permissions?.network?.length ?? 0) > 0 ||
      (manifest.permissions?.commands?.length ?? 0) > 0;
    const isBusy = busyId === entry.id || busyId === '__all__';

    return (
      <div
        key={entry.id}
        data-widget-gallery-card={isDevMode ? entry.id : undefined}
        data-catalog-slug={entry.id.replace(/^com\.pulsehub\./, '')}
        data-widget-category={entry.category}
        className={`gallery-card ${isInstalled ? 'gallery-card-installed' : ''}`}
      >
        <div className="gallery-card-top">
          <div className="gallery-card-title-group">
            <span className="gallery-card-name">{entry.title}</span>
            {isDevMode && <span className="gallery-card-id">{manifest.id}</span>}
          </div>
          {isDevMode && (
            <span className={`widget-kind-tag widget-kind-${manifest.renderer}`}>
              {manifest.renderer}
            </span>
          )}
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

        {isDevMode && (
          <>
            <div className="gallery-meta-row">
              <span className="gallery-meta-chip">{entry.sourceSummary}</span>
              <span className="gallery-meta-chip">
                {manifest.defaultSize.w}×{manifest.defaultSize.h}
              </span>
            </div>

            <div className="gallery-token-note" title={entry.tokenNotes}>
              {entry.tokenNotes}
            </div>
          </>
        )}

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
                ? wg.addingBusy
                : requiresApproval
                  ? wg.approveAndInstall
                  : wg.quickInstall}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="settings-stack" data-testid="widget-gallery">
      <div className="gallery-toolbar">
        <div className="gallery-filter-row" role="group" aria-label={wg.categories.all}>
          <button
            type="button"
            aria-pressed={filter === 'all'}
            data-gallery-category-filter="all"
            className={`chip-btn ${filter === 'all' ? 'chip-btn-active' : ''}`}
            onClick={() => setFilter('all')}
          >
            {`${wg.categories.all} (${catalogEntries.length})`}
          </button>
          {BUILTIN_WIDGET_CATEGORIES.map((category) => (
            <button
              key={category}
              type="button"
              aria-pressed={filter === category}
              data-gallery-category-filter={category}
              className={`chip-btn ${filter === category ? 'chip-btn-active' : ''}`}
              onClick={() => setFilter(category)}
            >
              {`${wg.categories[category]} (${categoryCounts[category]})`}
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
              ? wg.addingBusy
              : wg.installAll(missingPackages.length)}
        </button>
      </div>

      <div className="gallery-sections">
        {visibleGroups.map((group) => (
          <section
            key={group.category}
            className="gallery-category-section"
            data-gallery-category-section={group.category}
            aria-label={wg.categories[group.category]}
          >
            <div className="gallery-category-header">
              <span className="gallery-category-title">{wg.categories[group.category]}</span>
              <span className="gallery-category-count">{group.entries.length}</span>
            </div>
            <div className="gallery-grid">{group.entries.map(renderGalleryCard)}</div>
          </section>
        ))}
      </div>
    </div>
  );
};
