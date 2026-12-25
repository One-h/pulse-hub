import type {
  DetectedAcpAgent,
  NotificationPreset,
  NotificationRule,
  RendererKind,
  RichSketchBlock,
  RichSketchStyle,
  SharedResolverSummary,
  WidgetPackage,
} from '@contracts';
import type { AgentPreference } from '@shared/config/desktopSettings';
import type { ResolvedLocale } from '@shared/i18n';

export interface TargetWidgetContext {
  widgetId: string;
  name: string;
  renderer: RendererKind;
  topics?: string[];
}

export interface ActiveAgentSpec {
  id: string;
  label: string;
  command: string;
  args: string[];
}

export interface WidgetAgentPort {
  resolveActiveAgentSpec: (
    agents: DetectedAcpAgent[],
    pref: AgentPreference,
  ) => ActiveAgentSpec | null;
  openWithWidgetContext?: (target: TargetWidgetContext) => void;
  writeCardDragData?: (target: TargetWidgetContext, dataTransfer: DataTransfer) => void;
}

let registeredWidgetAgentPort: WidgetAgentPort | null = null;

export function registerWidgetAgentPort(port: WidgetAgentPort): () => void {
  registeredWidgetAgentPort = port;
  return () => {
    if (registeredWidgetAgentPort === port) {
      registeredWidgetAgentPort = null;
    }
  };
}

export function getWidgetAgentPort(): WidgetAgentPort | null {
  return registeredWidgetAgentPort;
}

export interface WidgetNotificationPort {
  isPresetInstalled: (
    rules: NotificationRule[],
    widgetId: string,
    preset: NotificationPreset,
  ) => boolean;
}

let registeredWidgetNotificationPort: WidgetNotificationPort | null = null;

export function registerWidgetNotificationPort(port: WidgetNotificationPort): () => void {
  registeredWidgetNotificationPort = port;
  return () => {
    if (registeredWidgetNotificationPort === port) {
      registeredWidgetNotificationPort = null;
    }
  };
}

export function getWidgetNotificationPort(): WidgetNotificationPort | null {
  return registeredWidgetNotificationPort;
}

export interface PackageApprovalResolverSummaryItem {
  id: string;
  title: string;
  steps: Array<{ text: string }>;
}

export interface PackageApprovalSharedResolverItem {
  id: string;
  text: string;
}

export interface PackageApprovalSourceItem {
  id: string;
  isNonGet?: boolean;
  httpMethod?: string;
  text: string;
}

export interface PackageApprovalSummary {
  resolvers: PackageApprovalResolverSummaryItem[];
  sharedResolvers: PackageApprovalSharedResolverItem[];
  sources: PackageApprovalSourceItem[];
}

export type PackageApprovalDescriber = (
  pkg: WidgetPackage,
  locale: ResolvedLocale,
  sharedResolvers: readonly SharedResolverSummary[],
) => PackageApprovalSummary;

let registeredPackageApprovalDescriber: PackageApprovalDescriber | null = null;

export function registerPackageApprovalDescriber(describer: PackageApprovalDescriber): () => void {
  registeredPackageApprovalDescriber = describer;
  return () => {
    if (registeredPackageApprovalDescriber === describer) {
      registeredPackageApprovalDescriber = null;
    }
  };
}

export function getPackageApprovalDescriber(): PackageApprovalDescriber | null {
  return registeredPackageApprovalDescriber;
}

export interface StandaloneSketchVideoExportInput {
  block: RichSketchBlock;
  title: string;
  style: RichSketchStyle;
  locale: ResolvedLocale;
  rootElement: HTMLElement | null;
}

export type StandaloneSketchVideoExporter = (
  input: StandaloneSketchVideoExportInput,
) => Promise<void>;

let registeredStandaloneSketchVideoExporter: StandaloneSketchVideoExporter | null = null;

export function registerStandaloneSketchVideoExporter(
  exporter: StandaloneSketchVideoExporter,
): () => void {
  registeredStandaloneSketchVideoExporter = exporter;
  return () => {
    if (registeredStandaloneSketchVideoExporter === exporter) {
      registeredStandaloneSketchVideoExporter = null;
    }
  };
}

export function getStandaloneSketchVideoExporter(): StandaloneSketchVideoExporter | null {
  return registeredStandaloneSketchVideoExporter;
}
