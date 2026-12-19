import {
  ACP_DRAWER_SESSION_ID,
  type AcpSessionCardRecord,
  type AcpSessionStatus,
  type WidgetBundle,
} from '@contracts';
import { getCurrentLocale, type ResolvedLocale } from '@shared/i18n';
import { isActiveVisibleAcpSession } from '../../lineage/model/acpLineage';
import {
  deriveDefaultAcpCardTitle,
  getPendingPermissions,
  isAcpObserverSessionId,
  type AcpSessionRuntimeState,
} from '../../timeline/model/acpSessionTimeline';

export interface ArchivableSessionCandidate {
  session: AcpSessionCardRecord;
  sessionId: string;
  title: string;
  effectiveStatus: Extract<AcpSessionStatus, 'done' | 'idle'>;
  linkedArtifactCount: number;
  updatedAt: number;
}

export interface SelectArchivableCompletedSessionsParams {
  sessions: readonly AcpSessionCardRecord[];
  runtimeById?: Readonly<Record<string, AcpSessionRuntimeState | undefined>>;
  bundles: readonly WidgetBundle[];
  activeCanvasId: string;
  locale?: ResolvedLocale;
}

function hasPendingPermission(
  session: AcpSessionCardRecord,
  runtime: AcpSessionRuntimeState | undefined,
): boolean {
  if (runtime) {
    return getPendingPermissions(runtime).length > 0;
  }
  return (session.timeline ?? []).some((item) => item.kind === 'permission' && !item.resolution);
}

/**
 * Select active, visible, non-archived, non-drawer ACP sessions on `activeCanvasId`
 * that are safe to batch-archive (`done` or `idle`, strictly excluding `running`,
 * `waiting`, and sessions with pending permission prompts).
 */
export function selectArchivableCompletedSessions({
  sessions,
  runtimeById = {},
  bundles,
  activeCanvasId,
  locale = getCurrentLocale(),
}: SelectArchivableCompletedSessionsParams): ArchivableSessionCandidate[] {
  const targetCanvasId = activeCanvasId.trim() || 'default';
  const artifactCountBySession = new Map<string, number>();

  for (const bundle of bundles) {
    const art = bundle.package.manifest.artifact;
    if (!art || (art.archivedAt != null && art.archivedAt > 0)) continue;
    const sid = art.sourceSessionId?.trim();
    if (!sid) continue;
    artifactCountBySession.set(sid, (artifactCountBySession.get(sid) ?? 0) + 1);
  }

  const out: ArchivableSessionCandidate[] = [];
  for (const session of sessions) {
    const sid = session.sessionId?.trim();
    if (!sid || sid === ACP_DRAWER_SESSION_ID || isAcpObserverSessionId(sid)) continue;
    if (!isActiveVisibleAcpSession(session)) continue;
    if ((session.canvasId?.trim() || 'default') !== targetCanvasId) continue;

    const runtime = runtimeById[sid];
    const effectiveStatus: AcpSessionStatus = runtime?.status ?? session.status ?? 'idle';
    if (effectiveStatus !== 'done' && effectiveStatus !== 'idle') continue;
    if (hasPendingPermission(session, runtime)) continue;

    const items = runtime?.items ?? session.timeline ?? [];
    const lastItemTs = items.length > 0 ? items[items.length - 1].ts : 0;
    const updatedAt = Math.max(session.updatedAt ?? 0, lastItemTs);
    const title =
      session.title?.trim() || deriveDefaultAcpCardTitle(session.engine, session.cwd, locale);

    out.push({
      session,
      sessionId: sid,
      title,
      effectiveStatus,
      linkedArtifactCount: artifactCountBySession.get(sid) ?? 0,
      updatedAt,
    });
  }

  out.sort((a, b) => {
    if (a.effectiveStatus !== b.effectiveStatus) {
      return a.effectiveStatus === 'done' ? -1 : 1;
    }
    if (b.updatedAt !== a.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.sessionId.localeCompare(b.sessionId);
  });

  return out;
}
