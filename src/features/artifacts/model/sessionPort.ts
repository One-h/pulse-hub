import type {
  AcpPermissionMode,
  AcpSessionCardRecord,
  CanvasInfo,
} from '@contracts';
import type { ResolvedLocale } from '@shared/i18n';

export type ParentCardStatus = 'same-canvas' | 'cross-canvas' | 'archived' | 'missing';

export interface ParentCardResolution {
  parentSessionId: string;
  status: ParentCardStatus;
  title: string;
  canvasId: string | null;
  canvasName: string | null;
  clickable: boolean;
  parentSession: AcpSessionCardRecord | null;
}

export interface CreateArtifactSessionInput {
  engine: string;
  cwd: string;
  title?: string;
  canvasId?: string;
  systemPrompt?: string | null;
  modelId?: string;
  thoughtLevel?: string;
  permissionMode?: AcpPermissionMode;
  autoDeliverArtifacts?: boolean;
  parentSessionId?: string | null;
}

export interface ArtifactSessionPort {
  resolveParentCardInfo: (
    session: Pick<AcpSessionCardRecord, 'parentSessionId'>,
    allSessions: readonly AcpSessionCardRecord[],
    canvases: readonly CanvasInfo[],
    activeCanvasId: string,
    locale?: ResolvedLocale,
  ) => ParentCardResolution | null;
  createSessionCard?: (
    input: CreateArtifactSessionInput,
  ) => Promise<{ sessionId: string } | null>;
  sendPrompt?: (sessionId: string, text: string) => Promise<void>;
  focusSession?: (info: ParentCardResolution) => void | Promise<void>;
}

let registeredArtifactSessionPort: ArtifactSessionPort | null = null;

export function registerArtifactSessionPort(port: ArtifactSessionPort): () => void {
  registeredArtifactSessionPort = port;
  return () => {
    if (registeredArtifactSessionPort === port) {
      registeredArtifactSessionPort = null;
    }
  };
}

export function getArtifactSessionPort(): ArtifactSessionPort | null {
  return registeredArtifactSessionPort;
}
