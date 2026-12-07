import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import type {
  ActionSpec,
  LocalePreference,
  NotificationPreset,
  ResolvedLocale,
  WidgetLocaleBundle,
  WidgetManifest,
} from '../generated/protocol';
import { enUS } from './en-US';
import type { LocaleDictionary } from './types';
import { zhCN } from './zh-CN';

export type { LocaleDictionary, LocalePreference, ResolvedLocale };
export { enUS, zhCN };

export const DEFAULT_LOCALE_PREFERENCE: LocalePreference = 'system';

export interface NavigatorLanguageLike {
  language?: string;
  languages?: readonly string[];
}

export function normalizeLocalePreference(raw: unknown): LocalePreference {
  if (raw === 'zh-CN' || raw === 'en-US' || raw === 'system') {
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().replace(/_/g, '-').toLowerCase();
    if (trimmed === 'system' || trimmed === '') return 'system';
    if (trimmed.startsWith('zh')) return 'zh-CN';
    if (trimmed.startsWith('en')) return 'en-US';
  }
  return DEFAULT_LOCALE_PREFERENCE;
}

export function parseResolvedLocaleTag(raw: string | undefined | null): ResolvedLocale {
  if (!raw) return 'en-US';
  const normalized = raw.trim().replace(/_/g, '-').toLowerCase();
  if (normalized.startsWith('zh')) {
    return 'zh-CN';
  }
  return 'en-US';
}

export function resolveSystemLocale(nav?: NavigatorLanguageLike): ResolvedLocale {
  const navObj: NavigatorLanguageLike | undefined =
    nav ?? (typeof globalThis.navigator !== 'undefined' ? globalThis.navigator : undefined);
  const primary = navObj?.language || navObj?.languages?.[0];
  if (typeof primary === 'string' && primary.trim().length > 0) {
    return parseResolvedLocaleTag(primary);
  }
  if (typeof process !== 'undefined' && process.env) {
    const envLang =
      process.env.PULSE_HUB_LOCALE ||
      process.env.LC_ALL ||
      process.env.LC_MESSAGES ||
      process.env.LANG;
    if (envLang && !/^(c|posix)(\.|$)/i.test(envLang.trim())) {
      return parseResolvedLocaleTag(envLang);
    }
  }
  return 'en-US';
}

export function resolveLocale(
  pref: LocalePreference | string | undefined | null,
  nav?: NavigatorLanguageLike,
): ResolvedLocale {
  const normalized = normalizeLocalePreference(pref);
  if (normalized === 'system') {
    return resolveSystemLocale(nav);
  }
  return normalized;
}

let currentResolvedLocale: ResolvedLocale = resolveSystemLocale();

export function getCurrentLocale(): ResolvedLocale {
  return currentResolvedLocale;
}

export function setCurrentLocale(locale: ResolvedLocale): void {
  currentResolvedLocale = locale;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

export function getDictionary(locale: ResolvedLocale = currentResolvedLocale): LocaleDictionary {
  return locale === 'zh-CN' ? zhCN : enUS;
}

export function isZhLocale(locale: ResolvedLocale = currentResolvedLocale): boolean {
  return locale === 'zh-CN';
}

export interface I18nContextValue {
  localePreference: LocalePreference;
  resolvedLocale: ResolvedLocale;
  t: LocaleDictionary;
  setLocalePreference: (next: LocalePreference) => void;
}

const I18nContext = createContext<I18nContextValue>({
  localePreference: DEFAULT_LOCALE_PREFERENCE,
  resolvedLocale: currentResolvedLocale,
  t: getDictionary(currentResolvedLocale),
  setLocalePreference: () => undefined,
});

export interface I18nProviderProps {
  locale?: ResolvedLocale;
  localePreference?: LocalePreference;
  resolvedLocale?: ResolvedLocale;
  onChangeLocalePreference?: (next: LocalePreference) => void;
  children?: ReactNode;
}

export function I18nProvider({
  locale,
  localePreference,
  resolvedLocale,
  onChangeLocalePreference,
  children,
}: I18nProviderProps) {
  const effectiveResolved = resolvedLocale ?? locale ?? resolveLocale(localePreference);
  const effectivePref = localePreference ?? locale ?? effectiveResolved;
  setCurrentLocale(effectiveResolved);

  useEffect(() => {
    setCurrentLocale(effectiveResolved);
  }, [effectiveResolved]);

  const onChangeRef = useRef(onChangeLocalePreference);
  onChangeRef.current = onChangeLocalePreference;

  const setLocalePreference = useCallback((next: LocalePreference) => {
    onChangeRef.current?.(next);
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      localePreference: effectivePref,
      resolvedLocale: effectiveResolved,
      t: getDictionary(effectiveResolved),
      setLocalePreference,
    }),
    [effectivePref, effectiveResolved, setLocalePreference],
  );

  return createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export function resolveLocaleBundle<T>(
  i18nMap: Record<string, T> | undefined | null,
  locale: ResolvedLocale = currentResolvedLocale,
): T | undefined {
  if (!i18nMap || typeof i18nMap !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(i18nMap, locale)) {
    return i18nMap[locale];
  }
  const targetLower = locale.toLowerCase();
  const baseLang = targetLower.split('-')[0];
  let prefixMatch: T | undefined;
  for (const [key, bundle] of Object.entries(i18nMap)) {
    const normalizedKey = key.trim().replace(/_/g, '-').toLowerCase();
    if (normalizedKey === targetLower) {
      return bundle;
    }
    if (!prefixMatch && (normalizedKey === baseLang || normalizedKey.startsWith(`${baseLang}-`))) {
      prefixMatch = bundle;
    }
  }
  return prefixMatch;
}

export function resolveWidgetName(
  manifest: Pick<WidgetManifest, 'name' | 'i18n'>,
  locale: ResolvedLocale = currentResolvedLocale,
  fallbackTitle?: string,
): string {
  const bundle = resolveLocaleBundle<WidgetLocaleBundle>(manifest.i18n, locale);
  const localized = bundle?.name?.trim();
  if (localized) return localized;
  return fallbackTitle?.trim() || manifest.name;
}

export function resolveWidgetDescription(
  manifest: Pick<WidgetManifest, 'i18n'>,
  locale: ResolvedLocale = currentResolvedLocale,
  fallbackDescription?: string,
): string | undefined {
  const bundle = resolveLocaleBundle<WidgetLocaleBundle>(manifest.i18n, locale);
  const localized = bundle?.description?.trim();
  if (localized) return localized;
  return fallbackDescription;
}

export function resolveWidgetActionLabel(
  manifest: Pick<WidgetManifest, 'i18n'>,
  action: Pick<ActionSpec, 'id' | 'label'>,
  locale: ResolvedLocale = currentResolvedLocale,
): string {
  const bundle = resolveLocaleBundle<WidgetLocaleBundle>(manifest.i18n, locale);
  const localized = bundle?.actions?.[action.id]?.trim();
  return localized || action.label;
}

export function resolveWidgetActions(
  manifest: Pick<WidgetManifest, 'actions' | 'i18n'>,
  locale: ResolvedLocale = currentResolvedLocale,
): ActionSpec[] {
  return (manifest.actions ?? []).map((action) => ({
    ...action,
    label: resolveWidgetActionLabel(manifest, action, locale),
  }));
}

export function resolveWidgetConfigSchema(
  manifest: Pick<WidgetManifest, 'configSchema' | 'i18n'>,
  locale: ResolvedLocale = currentResolvedLocale,
): Record<string, unknown> {
  const schema = manifest.configSchema;
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return {};
  }
  const bundle = resolveLocaleBundle<WidgetLocaleBundle>(manifest.i18n, locale);
  const fieldOverrides = bundle?.configSchema;
  if (!fieldOverrides || typeof fieldOverrides !== 'object') {
    return schema;
  }
  const rawProps = schema.properties;
  if (!rawProps || typeof rawProps !== 'object' || Array.isArray(rawProps)) {
    return schema;
  }
  const nextProps: Record<string, unknown> = {};
  for (const [key, rawField] of Object.entries(rawProps)) {
    if (!rawField || typeof rawField !== 'object' || Array.isArray(rawField)) {
      nextProps[key] = rawField;
      continue;
    }
    const override = fieldOverrides[key];
    if (!override) {
      nextProps[key] = rawField;
      continue;
    }
    const fieldClone: Record<string, unknown> = { ...(rawField as Record<string, unknown>) };
    if (typeof override.label === 'string' && override.label.trim().length > 0) {
      fieldClone.title = override.label.trim();
    }
    if (typeof override.description === 'string' && override.description.trim().length > 0) {
      fieldClone.description = override.description.trim();
    }
    if (typeof override.placeholder === 'string' && override.placeholder.trim().length > 0) {
      fieldClone.placeholder = override.placeholder.trim();
    }
    nextProps[key] = fieldClone;
  }
  return {
    ...schema,
    properties: nextProps,
  };
}

export function resolveWidgetNotificationPreset(
  manifest: Pick<WidgetManifest, 'i18n'>,
  preset: NotificationPreset,
  locale: ResolvedLocale = currentResolvedLocale,
): NotificationPreset {
  const bundle = resolveLocaleBundle<WidgetLocaleBundle>(manifest.i18n, locale);
  const override = bundle?.notificationPresets?.[preset.id];
  if (!override) return preset;
  const nextOs = preset.actions.osNotification
    ? {
        ...preset.actions.osNotification,
        title: override.title?.trim() || preset.actions.osNotification.title,
        body: override.body?.trim() || preset.actions.osNotification.body,
      }
    : preset.actions.osNotification;
  return {
    ...preset,
    name: override.name?.trim() || preset.name,
    description: override.description?.trim() || preset.description,
    actions: {
      ...preset.actions,
      osNotification: nextOs,
    },
  };
}

export function resolveCanvasDisplayName(
  canvas: { id: string; name: string },
  locale: ResolvedLocale = currentResolvedLocale,
): string {
  const dict = getDictionary(locale);
  if (canvas.id === 'default' && (canvas.name === '默认画布' || canvas.name === 'Default Canvas')) {
    return dict.canvasSwitcher.defaultCanvasName;
  }
  if (canvas.id === 'focus' && (canvas.name === '专注雷达' || canvas.name === 'Focus Radar')) {
    return dict.canvasSwitcher.focusCanvasName;
  }
  return canvas.name;
}
