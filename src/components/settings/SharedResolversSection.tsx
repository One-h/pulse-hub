import React, { useMemo, useState } from 'react';
import type {
  ResolverExtractSource,
  SharedResolverSpec,
  SharedResolverSummary,
  SharedResolverTestResult,
} from '@contracts';
import type { WidgetBundleDto } from '../../canvas-runtime/canvasSync';
import type { PromoteWidgetResolverInput } from '../../hooks/useSharedResolvers';
import { resolveWidgetName, useI18n } from '@shared/i18n';
import { useDeveloperMode } from '@shared/lib/developerMode';
import { formatErrorFeedback } from '@shared/lib/errorFeedback';
import { CollapsibleDetails, InfoTip } from '@shared/ui/InfoTip';
import '../../styles/shared-resolvers.css';

export interface SharedResolversSectionProps {
  sharedResolvers: readonly SharedResolverSummary[];
  bundles?: readonly WidgetBundleDto[];
  developerMode?: boolean;
  onSave: (spec: SharedResolverSpec) => Promise<SharedResolverSummary>;
  onDelete: (id: string) => Promise<boolean>;
  onReset: (id: string) => Promise<SharedResolverSummary | null>;
  onTest: (target: { id?: string; spec?: SharedResolverSpec }) => Promise<SharedResolverTestResult>;
  onPromoteFromCard?: (input: PromoteWidgetResolverInput) => Promise<unknown>;
  onWidgetUpdated?: () => void;
  onNotify: (msg: string) => void;
}

interface EditorFormState {
  editingExistingId: string | null;
  id: string;
  name: string;
  description: string;
  url: string;
  method: string;
  bodyText: string;
  extractName: string;
  extractSource: 'json' | 'header' | 'cookie';
  extractPath: string;
  protectValue: boolean;
  allowedHostsText: string;
  cacheTtlSec: string;
}

const DEFAULT_FORM: EditorFormState = {
  editingExistingId: null,
  id: '',
  name: '',
  description: '',
  url: '',
  method: 'POST',
  bodyText: '',
  extractName: 'token',
  extractSource: 'json',
  extractPath: 'access_token',
  protectValue: true,
  allowedHostsText: '',
  cacheTtlSec: '300',
};

function slugifyResolverId(raw: string): string {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return base || `shared_${Date.now().toString(36)}`;
}

function parseAllowedHostsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

function extractUrlAuthority(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.host || null;
  } catch {
    return null;
  }
}

function formFromSpec(spec: SharedResolverSpec): EditorFormState {
  const firstStep = spec.steps?.[0];
  const firstExtract = firstStep?.extract?.[0];
  const src: 'json' | 'header' | 'cookie' =
    firstExtract?.from === 'header' || firstExtract?.from === 'cookie'
      ? firstExtract.from
      : 'json';
  return {
    editingExistingId: spec.id,
    id: spec.id,
    name: spec.name,
    description: spec.description ?? '',
    url: firstStep?.url ?? '',
    method: (firstStep?.method ?? 'GET').toUpperCase(),
    bodyText: firstStep?.body !== undefined && firstStep.body !== null
      ? typeof firstStep.body === 'string'
        ? firstStep.body
        : JSON.stringify(firstStep.body, null, 2)
      : '',
    extractName: firstExtract?.name ?? 'token',
    extractSource: src,
    extractPath:
      src === 'cookie'
        ? (firstExtract?.cookieName ?? '')
        : (firstExtract?.path ?? 'access_token'),
    protectValue: firstExtract ? firstExtract.sensitive !== false : true,
    allowedHostsText: (spec.allowedTargetHosts ?? []).join(', '),
    cacheTtlSec: String(spec.cacheTtlSec ?? 300),
  };
}

export const SharedResolversSection: React.FC<SharedResolversSectionProps> = ({
  sharedResolvers,
  bundles = [],
  developerMode,
  onSave,
  onDelete,
  onReset,
  onTest,
  onPromoteFromCard,
  onWidgetUpdated,
  onNotify,
}) => {
  const { resolvedLocale, t } = useI18n();
  const srCopy = t.extensionsTab.sharedResolvers;
  const isDevMode = useDeveloperMode(developerMode);

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<EditorFormState>(DEFAULT_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [promoteOpen, setPromoteOpen] = useState(false);
  const [promotingKey, setPromotingKey] = useState<string | null>(null);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, SharedResolverTestResult>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const promotableCandidates = useMemo(() => {
    const out: Array<{
      widgetId: string;
      widgetTitle: string;
      resolverId: string;
      resolverTitle: string;
      hosts: string[];
    }> = [];
    for (const bundle of bundles) {
      const m = bundle.package.manifest;
      for (const res of m.resolvers ?? []) {
        out.push({
          widgetId: m.id,
          widgetTitle: resolveWidgetName(m, resolvedLocale),
          resolverId: res.id,
          resolverTitle: res.label?.trim() || res.id,
          hosts: m.permissions?.network ?? [],
        });
      }
    }
    return out;
  }, [bundles, resolvedLocale]);

  const openCreateForm = () => {
    setForm(DEFAULT_FORM);
    setFormError(null);
    setPromoteOpen(false);
    setFormOpen(true);
  };

  const openEditForm = (item: SharedResolverSummary) => {
    setForm(formFromSpec(item.spec));
    setFormError(null);
    setPromoteOpen(false);
    setFormOpen(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const cleanName = form.name.trim();
    if (!cleanName) {
      setFormError(srCopy.validationNameRequired);
      return;
    }

    const stepHost = extractUrlAuthority(form.url);
    if (!stepHost) {
      setFormError(srCopy.validationUrlRequired);
      return;
    }

    const allowedHosts = parseAllowedHostsInput(form.allowedHostsText);
    if (form.protectValue && allowedHosts.length === 0) {
      setFormError(srCopy.validationAllowedHostsRequired);
      return;
    }

    let parsedBody: unknown = undefined;
    if (form.bodyText.trim().length > 0) {
      try {
        parsedBody = JSON.parse(form.bodyText);
      } catch {
        setFormError(srCopy.validationInvalidBody);
        return;
      }
    }

    const cleanId =
      form.editingExistingId ??
      (isDevMode && form.id.trim() ? form.id.trim() : slugifyResolverId(cleanName));
    const ttlNum = Number(form.cacheTtlSec.trim());
    const cacheTtlSec = Number.isFinite(ttlNum) && ttlNum >= 0 ? Math.round(ttlNum) : 300;
    const extractName = form.extractName.trim() || 'token';
    const extractFrom: ResolverExtractSource = form.extractSource;

    const spec: SharedResolverSpec = {
      id: cleanId,
      name: cleanName,
      description: form.description.trim() || null,
      steps: [
        {
          id: 'fetch',
          type: 'http',
          url: form.url.trim(),
          method: form.method.trim().toUpperCase() || 'GET',
          contentType: parsedBody !== undefined ? 'json' : null,
          headers: {},
          body: parsedBody,
          extract: [
            {
              name: extractName,
              from: extractFrom,
              path: extractFrom === 'cookie' ? null : form.extractPath.trim() || 'access_token',
              cookieName:
                extractFrom === 'cookie' ? form.extractPath.trim() || null : null,
              sensitive: form.protectValue,
            },
          ],
        },
      ],
      cacheTtlSec,
      allowedTargetHosts: allowedHosts,
      permissions: {
        network: [stepHost],
        commands: [],
        resolvers: [],
      },
    };

    setSaving(true);
    try {
      const saved = await onSave(spec);
      setFormOpen(false);
      setForm(DEFAULT_FORM);
      onNotify(srCopy.savedToast(saved.spec.name));
    } catch (err) {
      const fb = formatErrorFeedback(srCopy.saveFailedSummary, err, undefined, resolvedLocale);
      setFormError(
        isDevMode && fb.technicalDetails
          ? `${fb.summary}: ${fb.technicalDetails}`
          : `${fb.summary} · ${fb.suggestion}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (item: SharedResolverSummary) => {
    setTestingId(item.spec.id);
    try {
      const result = await onTest({ id: item.spec.id });
      setTestResults((prev) => ({ ...prev, [item.spec.id]: result }));
    } catch (err) {
      const fb = formatErrorFeedback(srCopy.testFailedSummary, err, undefined, resolvedLocale);
      setTestResults((prev) => ({
        ...prev,
        [item.spec.id]: {
          ok: false,
          resolverId: item.spec.id,
          elapsedMs: 0,
          vars: [],
          error: isDevMode && fb.technicalDetails ? fb.technicalDetails : fb.summary,
          status: item.status,
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleReset = async (item: SharedResolverSummary) => {
    setBusyId(item.spec.id);
    try {
      await onReset(item.spec.id);
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[item.spec.id];
        return next;
      });
      onNotify(srCopy.resetToast(item.spec.name));
    } catch (err) {
      const fb = formatErrorFeedback(srCopy.resetFailedSummary, err, undefined, resolvedLocale);
      onNotify(`${fb.summary} · ${fb.suggestion}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: SharedResolverSummary) => {
    if (confirmDeleteId !== item.spec.id) {
      setConfirmDeleteId(item.spec.id);
      return;
    }
    setBusyId(item.spec.id);
    try {
      await onDelete(item.spec.id);
      setConfirmDeleteId(null);
      onNotify(srCopy.deletedToast(item.spec.name));
    } catch (err) {
      const fb = formatErrorFeedback(srCopy.deleteFailedSummary, err, undefined, resolvedLocale);
      onNotify(`${fb.summary} · ${fb.suggestion}`);
    } finally {
      setBusyId(null);
    }
  };

  const handlePromote = async (cand: (typeof promotableCandidates)[number]) => {
    if (!onPromoteFromCard) return;
    const key = `${cand.widgetId}:${cand.resolverId}`;
    setPromotingKey(key);
    try {
      const existingIds = new Set(sharedResolvers.map((s) => s.spec.id));
      let nextSharedId = cand.resolverId;
      let suffix = 2;
      while (existingIds.has(nextSharedId)) {
        nextSharedId = `${cand.resolverId}_${suffix}`;
        suffix += 1;
      }
      await onPromoteFromCard({
        widgetId: cand.widgetId,
        privateResolverId: cand.resolverId,
        sharedId: nextSharedId,
        name: cand.resolverTitle,
        allowedTargetHosts: cand.hosts.length > 0 ? cand.hosts : undefined,
      });
      onWidgetUpdated?.();
      onNotify(srCopy.promotedToast(cand.resolverTitle));
      setPromoteOpen(false);
    } catch (err) {
      const fb = formatErrorFeedback(srCopy.promoteFailedSummary, err, undefined, resolvedLocale);
      onNotify(`${fb.summary} · ${fb.suggestion}`);
    } finally {
      setPromotingKey(null);
    }
  };

  return (
    <div className="settings-section-box" data-testid="shared-resolvers-section">
      <div className="shared-resolvers-header">
        <div className="shared-resolvers-heading-group">
          <div className="token-inspector-title">
            {isDevMode ? srCopy.sectionTitleDev : srCopy.sectionTitle}
          </div>
          <InfoTip text={srCopy.sectionTip} />
        </div>
        <div className="shared-resolvers-toolbar">
          {onPromoteFromCard && (
            <button
              type="button"
              className="ghost-btn"
              data-testid="shared-resolvers-promote-toggle"
              onClick={() => {
                setFormOpen(false);
                setPromoteOpen((prev) => !prev);
              }}
            >
              {srCopy.promoteBtn}
            </button>
          )}
          <button
            type="button"
            className="primary-btn"
            data-testid="shared-resolvers-new-btn"
            onClick={openCreateForm}
          >
            {srCopy.newBtn}
          </button>
        </div>
      </div>

      <p className="modal-hint">{srCopy.sectionDesc}</p>

      {promoteOpen && (
        <div className="shared-resolver-promote-panel" data-testid="shared-resolvers-promote-panel">
          <div className="shared-resolver-form-title">{srCopy.promotePanelTitle}</div>
          {promotableCandidates.length === 0 ? (
            <div className="schema-empty">{srCopy.promoteEmpty}</div>
          ) : (
            promotableCandidates.map((cand) => {
              const key = `${cand.widgetId}:${cand.resolverId}`;
              return (
                <div
                  key={key}
                  className="shared-resolver-promote-row"
                  data-testid="shared-resolver-promote-candidate"
                >
                  <div>
                    <strong>{cand.resolverTitle}</strong> · <span>{cand.widgetTitle}</span>
                  </div>
                  <button
                    type="button"
                    className="primary-btn"
                    disabled={promotingKey === key}
                    data-testid="shared-resolver-promote-btn"
                    onClick={() => void handlePromote(cand)}
                  >
                    {srCopy.promoteActionBtn}
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}

      {formOpen && (
        <form
          className="shared-resolver-form"
          data-testid="shared-resolver-form"
          onSubmit={(e) => void handleSubmitForm(e)}
        >
          <div className="shared-resolver-form-title">
            {form.editingExistingId ? srCopy.formEditTitle : srCopy.formCreateTitle}
          </div>
          <div className="shared-resolver-form-grid">
            <div className="shared-resolver-field">
              <label htmlFor="sr-name">{srCopy.fieldNameLabel}</label>
              <input
                id="sr-name"
                data-testid="sr-input-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder={srCopy.fieldNamePlaceholder}
              />
            </div>

            {isDevMode && (
              <div className="shared-resolver-field">
                <label htmlFor="sr-id">{srCopy.fieldIdLabelDev}</label>
                <input
                  id="sr-id"
                  data-testid="sr-input-id"
                  value={form.id}
                  disabled={Boolean(form.editingExistingId)}
                  onChange={(e) => setForm((f) => ({ ...f, id: e.target.value }))}
                  placeholder="ops_sso"
                />
              </div>
            )}

            <div className="shared-resolver-field">
              <label htmlFor="sr-desc">{srCopy.fieldDescLabel}</label>
              <input
                id="sr-desc"
                data-testid="sr-input-desc"
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder={srCopy.fieldDescPlaceholder}
              />
            </div>

            <div className="shared-resolver-field shared-resolver-field--full">
              <label htmlFor="sr-url">{srCopy.fieldStepUrlLabel}</label>
              <input
                id="sr-url"
                data-testid="sr-input-url"
                value={form.url}
                onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                placeholder={srCopy.fieldStepUrlPlaceholder}
              />
            </div>

            <div className="shared-resolver-field">
              <label htmlFor="sr-method">{srCopy.fieldStepMethodLabel}</label>
              <select
                id="sr-method"
                data-testid="sr-input-method"
                value={form.method}
                onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
              </select>
            </div>

            <div className="shared-resolver-field">
              <label htmlFor="sr-ttl">{srCopy.fieldCacheTtlLabel}</label>
              <input
                id="sr-ttl"
                type="number"
                min={0}
                data-testid="sr-input-ttl"
                value={form.cacheTtlSec}
                onChange={(e) => setForm((f) => ({ ...f, cacheTtlSec: e.target.value }))}
              />
            </div>

            <div className="shared-resolver-field">
              <label htmlFor="sr-extract-name">{srCopy.fieldExtractNameLabel}</label>
              <input
                id="sr-extract-name"
                data-testid="sr-input-extract-name"
                value={form.extractName}
                onChange={(e) => setForm((f) => ({ ...f, extractName: e.target.value }))}
                placeholder="token"
              />
            </div>

            <div className="shared-resolver-field">
              <label htmlFor="sr-extract-source">{srCopy.fieldExtractSourceLabel}</label>
              <select
                id="sr-extract-source"
                data-testid="sr-input-extract-source"
                value={form.extractSource}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    extractSource: e.target.value as 'json' | 'header' | 'cookie',
                  }))
                }
              >
                <option value="json">{srCopy.extractSourceOptions.json}</option>
                <option value="header">{srCopy.extractSourceOptions.header}</option>
                <option value="cookie">{srCopy.extractSourceOptions.cookie}</option>
              </select>
            </div>

            <div className="shared-resolver-field shared-resolver-field--full">
              <label htmlFor="sr-extract-path">{srCopy.fieldExtractPathLabel}</label>
              <input
                id="sr-extract-path"
                data-testid="sr-input-extract-path"
                value={form.extractPath}
                onChange={(e) => setForm((f) => ({ ...f, extractPath: e.target.value }))}
                placeholder="access_token"
              />
            </div>

            <div className="shared-resolver-field shared-resolver-field--full">
              <label htmlFor="sr-allowed-hosts">{srCopy.fieldAllowedHostsLabel}</label>
              <input
                id="sr-allowed-hosts"
                data-testid="sr-input-allowed-hosts"
                value={form.allowedHostsText}
                onChange={(e) => setForm((f) => ({ ...f, allowedHostsText: e.target.value }))}
                placeholder={srCopy.fieldAllowedHostsPlaceholder}
              />
              <span className="modal-hint">{srCopy.fieldAllowedHostsHint}</span>
            </div>

            <div className="shared-resolver-field shared-resolver-field--full">
              <label className="shared-resolver-checkbox-row">
                <input
                  type="checkbox"
                  data-testid="sr-input-protect"
                  checked={form.protectValue}
                  onChange={(e) => setForm((f) => ({ ...f, protectValue: e.target.checked }))}
                />
                <span>{srCopy.fieldProtectValueLabel}</span>
              </label>
            </div>

            <div className="shared-resolver-field shared-resolver-field--full">
              <label htmlFor="sr-body">{srCopy.fieldStepBodyLabel}</label>
              <textarea
                id="sr-body"
                rows={2}
                data-testid="sr-input-body"
                value={form.bodyText}
                onChange={(e) => setForm((f) => ({ ...f, bodyText: e.target.value }))}
                placeholder='{"grant":"session"}'
              />
            </div>
          </div>

          {formError && (
            <div className="shared-resolver-form-error" data-testid="shared-resolver-form-error">
              {formError}
            </div>
          )}

          <div className="btn-row">
            <button
              type="button"
              className="ghost-btn"
              disabled={saving}
              onClick={() => {
                setFormOpen(false);
                setFormError(null);
              }}
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              className="primary-btn"
              data-testid="shared-resolver-save-btn"
              disabled={saving}
            >
              {t.common.save}
            </button>
          </div>
        </form>
      )}

      <div className="shared-resolvers-list" data-testid="shared-resolvers-list">
        {sharedResolvers.length === 0 ? (
          <div className="schema-empty" data-testid="shared-resolvers-empty">
            {srCopy.emptyState}
          </div>
        ) : (
          sharedResolvers.map((item) => {
            const st = item.status;
            const statusKind = st.circuitOpen
              ? 'paused'
              : st.cached
                ? 'cached'
                : 'ready';
            const statusLabel = st.circuitOpen
              ? srCopy.statusPaused
              : st.cached
                ? srCopy.statusCached
                : srCopy.statusReady;
            const testResult = testResults[item.spec.id];

            return (
              <div
                key={item.spec.id}
                className="shared-resolver-card"
                data-testid="shared-resolver-item"
                data-shared-resolver-id={item.spec.id}
                data-resolver-status={statusKind}
              >
                <div className="shared-resolver-card-top">
                  <div>
                    <div className="shared-resolver-title-row">
                      <span className="shared-resolver-name">{item.spec.name}</span>
                      <span
                        className={`shared-resolver-status-pill ${
                          statusKind === 'cached'
                            ? 'shared-resolver-status-pill--cached'
                            : statusKind === 'paused'
                              ? 'shared-resolver-status-pill--paused'
                              : ''
                        }`}
                        data-testid="shared-resolver-status-pill"
                      >
                        {statusLabel}
                      </span>
                      {isDevMode && (
                        <code className="shared-resolver-dev-id">{`{{shared:${item.spec.id}.*}}`}</code>
                      )}
                    </div>
                    {item.spec.description && (
                      <div className="shared-resolver-desc">{item.spec.description}</div>
                    )}
                  </div>

                  <div className="shared-resolver-actions">
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={testingId === item.spec.id || busyId === item.spec.id}
                      data-testid="shared-resolver-test-btn"
                      onClick={() => void handleTest(item)}
                    >
                      {testingId === item.spec.id ? srCopy.testingBtn : srCopy.testBtn}
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busyId === item.spec.id}
                      data-testid="shared-resolver-reset-btn"
                      onClick={() => void handleReset(item)}
                    >
                      {srCopy.resetBtn}
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busyId === item.spec.id}
                      data-testid="shared-resolver-edit-btn"
                      onClick={() => openEditForm(item)}
                    >
                      {srCopy.editBtn}
                    </button>
                    <button
                      type="button"
                      className="danger-btn"
                      disabled={busyId === item.spec.id}
                      data-testid="shared-resolver-delete-btn"
                      onClick={() => void handleDelete(item)}
                    >
                      {confirmDeleteId === item.spec.id
                        ? srCopy.confirmDeleteBtn
                        : srCopy.deleteBtn}
                    </button>
                  </div>
                </div>

                <div className="shared-resolver-meta-row">
                  <span className="shared-resolver-reuse-pill" data-testid="shared-resolver-reuse">
                    {srCopy.reuseCount(item.referencedWidgetCount ?? 0)}
                  </span>
                  {item.hasSensitiveVars && (
                    <span className="shared-resolver-protected-pill">
                      🔒 {srCopy.protectedBadge}
                    </span>
                  )}
                </div>

                <div className="shared-resolver-hosts-row" data-testid="shared-resolver-hosts">
                  <span>{srCopy.allowedHostsLabel}:</span>
                  {(item.spec.allowedTargetHosts?.length ?? 0) === 0 ? (
                    <span>{srCopy.allowedHostsEmpty}</span>
                  ) : (
                    (item.spec.allowedTargetHosts ?? []).map((host) => (
                      <span key={host} className="shared-resolver-host-chip">
                        {host}
                      </span>
                    ))
                  )}
                </div>

                {st.circuitOpen && st.lastError && (
                  <CollapsibleDetails summary={t.common.detailsSummary} defaultOpen={isDevMode}>
                    <code>{st.lastError}</code>
                  </CollapsibleDetails>
                )}

                {testResult && (
                  <div
                    className={`shared-resolver-test-box ${
                      testResult.ok
                        ? 'shared-resolver-test-box--ok'
                        : 'shared-resolver-test-box--error'
                    }`}
                    data-testid="shared-resolver-test-result"
                    data-test-ok={testResult.ok ? 'true' : 'false'}
                  >
                    {testResult.ok ? (
                      <>
                        <strong>{srCopy.testPassed(testResult.elapsedMs)}</strong>
                        {(testResult.vars?.length ?? 0) > 0 && (
                          <div className="shared-resolver-test-vars">
                            {(testResult.vars ?? []).map((v) => (
                              <div key={v.name} className="shared-resolver-test-var-row">
                                <span className="shared-resolver-test-var-name">
                                  {v.name}
                                  {v.sensitive ? ` · ${srCopy.testProtectedTag}` : ''}
                                </span>
                                <span className="shared-resolver-test-var-preview">
                                  {v.sensitive ? '••••••••' : v.preview}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <strong>{srCopy.testFailedSummary}</strong>
                        {testResult.error && (
                          <CollapsibleDetails
                            summary={t.common.detailsSummary}
                            defaultOpen={isDevMode}
                          >
                            <code>{testResult.error}</code>
                          </CollapsibleDetails>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
