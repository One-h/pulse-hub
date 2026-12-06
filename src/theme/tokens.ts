export type ThemeId = 'obsidian' | 'paper' | 'slate' | 'amber';

export interface DesignTokens {
  id: ThemeId;
  name: string;
  description: string;
  mode: 'dark' | 'light';
  colors: {
    canvasBg: string;
    canvasGrid: string;
    surface: string;
    surfaceElevated: string;
    border: string;
    borderStrong: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    accent: string;
    accentSoft: string;
    success: string;
    warning: string;
    danger: string;
  };
  typography: {
    fontSans: string;
    fontMono: string;
    sizeXs: number;
    sizeSm: number;
    sizeMd: number;
    sizeLg: number;
    sizeXl: number;
  };
  spacing: {
    xs: number;
    sm: number;
    md: number;
    lg: number;
  };
  radii: {
    sm: number;
    md: number;
    lg: number;
  };
  shadow: {
    card: string;
    floating: string;
  };
}

const BASE_TYPOGRAPHY = {
  fontSans:
    "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', system-ui, sans-serif",
  fontMono:
    "'SF Mono', ui-monospace, 'JetBrains Mono', Menlo, Monaco, Consolas, monospace",
  sizeXs: 11,
  sizeSm: 12,
  sizeMd: 14,
  sizeLg: 18,
  sizeXl: 26,
};

const BASE_SPACING = { xs: 4, sm: 8, md: 14, lg: 20 };
const BASE_RADII = { sm: 7, md: 13, lg: 18 };

export const THEMES: Record<ThemeId, DesignTokens> = {
  obsidian: {
    id: 'obsidian',
    name: 'Obsidian',
    description: '深邃石墨暗色 · 高对比清晰层次',
    mode: 'dark',
    colors: {
      canvasBg: '#0b0c0f',
      canvasGrid: 'rgba(255, 255, 255, 0.065)',
      surface: '#13151a',
      surfaceElevated: '#1b1e25',
      border: 'rgba(255, 255, 255, 0.08)',
      borderStrong: 'rgba(255, 255, 255, 0.16)',
      textPrimary: '#f3f4f6',
      textSecondary: '#9ca3af',
      textMuted: '#6b7280',
      accent: '#7c8cf8',
      accentSoft: 'rgba(124, 140, 248, 0.16)',
      success: '#34d399',
      warning: '#fbbf24',
      danger: '#fb7185',
    },
    typography: BASE_TYPOGRAPHY,
    spacing: BASE_SPACING,
    radii: BASE_RADII,
    shadow: {
      card: '0 10px 30px rgba(0, 0, 0, 0.45), 0 1px 0 rgba(255, 255, 255, 0.04) inset',
      floating: '0 18px 48px rgba(0, 0, 0, 0.62)',
    },
  },
  paper: {
    id: 'paper',
    name: 'Paper',
    description: '温润日光浅色 · 极简编辑部质感',
    mode: 'light',
    colors: {
      canvasBg: '#f4f3ef',
      canvasGrid: 'rgba(24, 24, 27, 0.09)',
      surface: '#ffffff',
      surfaceElevated: '#faf9f6',
      border: 'rgba(24, 24, 27, 0.09)',
      borderStrong: 'rgba(24, 24, 27, 0.18)',
      textPrimary: '#18181b',
      textSecondary: '#52525b',
      textMuted: '#a1a1aa',
      accent: '#2563eb',
      accentSoft: 'rgba(37, 99, 235, 0.10)',
      success: '#059669',
      warning: '#d97706',
      danger: '#e11d48',
    },
    typography: BASE_TYPOGRAPHY,
    spacing: BASE_SPACING,
    radii: BASE_RADII,
    shadow: {
      card: '0 8px 24px rgba(24, 24, 27, 0.07), 0 1px 2px rgba(24, 24, 27, 0.05)',
      floating: '0 16px 40px rgba(24, 24, 27, 0.14)',
    },
  },
  slate: {
    id: 'slate',
    name: 'Nordic Slate',
    description: '冷静灰蓝 · 低饱和青绿强调',
    mode: 'dark',
    colors: {
      canvasBg: '#0e1318',
      canvasGrid: 'rgba(148, 163, 184, 0.10)',
      surface: '#151c23',
      surfaceElevated: '#1d2630',
      border: 'rgba(148, 163, 184, 0.12)',
      borderStrong: 'rgba(148, 163, 184, 0.24)',
      textPrimary: '#e6edf3',
      textSecondary: '#8b98a5',
      textMuted: '#5a6672',
      accent: '#2dd4bf',
      accentSoft: 'rgba(45, 212, 191, 0.14)',
      success: '#4ade80',
      warning: '#facc15',
      danger: '#f87171',
    },
    typography: BASE_TYPOGRAPHY,
    spacing: BASE_SPACING,
    radii: BASE_RADII,
    shadow: {
      card: '0 10px 30px rgba(3, 7, 12, 0.5)',
      floating: '0 18px 48px rgba(3, 7, 12, 0.68)',
    },
  },
  amber: {
    id: 'amber',
    name: 'Studio Amber',
    description: '暖炭黑与琥珀 · 柔和护眼终端感',
    mode: 'dark',
    colors: {
      canvasBg: '#110f0d',
      canvasGrid: 'rgba(245, 239, 230, 0.07)',
      surface: '#1a1714',
      surfaceElevated: '#231f1b',
      border: 'rgba(245, 239, 230, 0.09)',
      borderStrong: 'rgba(245, 239, 230, 0.18)',
      textPrimary: '#f5efe6',
      textSecondary: '#a89f93',
      textMuted: '#6f675e',
      accent: '#f59e0b',
      accentSoft: 'rgba(245, 158, 11, 0.16)',
      success: '#4ade80',
      warning: '#fbbf24',
      danger: '#f87171',
    },
    typography: BASE_TYPOGRAPHY,
    spacing: BASE_SPACING,
    radii: BASE_RADII,
    shadow: {
      card: '0 10px 30px rgba(0, 0, 0, 0.52)',
      floating: '0 18px 48px rgba(0, 0, 0, 0.72)',
    },
  },
};

export const THEME_LIST: DesignTokens[] = Object.values(THEMES);

export function applyThemeTokensToDom(tokens: DesignTokens): void {
  const root = document.documentElement;
  root.dataset.theme = tokens.id;
  root.style.setProperty('--ph-canvas-bg', tokens.colors.canvasBg);
  root.style.setProperty('--ph-canvas-grid', tokens.colors.canvasGrid);
  root.style.setProperty('--ph-surface', tokens.colors.surface);
  root.style.setProperty('--ph-surface-elevated', tokens.colors.surfaceElevated);
  root.style.setProperty('--ph-border', tokens.colors.border);
  root.style.setProperty('--ph-border-strong', tokens.colors.borderStrong);
  root.style.setProperty('--ph-text-primary', tokens.colors.textPrimary);
  root.style.setProperty('--ph-text-secondary', tokens.colors.textSecondary);
  root.style.setProperty('--ph-text-muted', tokens.colors.textMuted);
  root.style.setProperty('--ph-accent', tokens.colors.accent);
  root.style.setProperty('--ph-accent-soft', tokens.colors.accentSoft);
  root.style.setProperty('--ph-success', tokens.colors.success);
  root.style.setProperty('--ph-warning', tokens.colors.warning);
  root.style.setProperty('--ph-danger', tokens.colors.danger);
  root.style.setProperty('--ph-font-sans', tokens.typography.fontSans);
  root.style.setProperty('--ph-font-mono', tokens.typography.fontMono);
  root.style.setProperty('--ph-text-xs', `${tokens.typography.sizeXs}px`);
  root.style.setProperty('--ph-text-sm', `${tokens.typography.sizeSm}px`);
  root.style.setProperty('--ph-text-md', `${tokens.typography.sizeMd}px`);
  root.style.setProperty('--ph-text-lg', `${tokens.typography.sizeLg}px`);
  root.style.setProperty('--ph-text-xl', `${tokens.typography.sizeXl}px`);
  root.style.setProperty('--ph-space-xs', `${tokens.spacing.xs}px`);
  root.style.setProperty('--ph-space-sm', `${tokens.spacing.sm}px`);
  root.style.setProperty('--ph-space-md', `${tokens.spacing.md}px`);
  root.style.setProperty('--ph-space-lg', `${tokens.spacing.lg}px`);
  root.style.setProperty('--ph-radius-sm', `${tokens.radii.sm}px`);
  root.style.setProperty('--ph-radius-md', `${tokens.radii.md}px`);
  root.style.setProperty('--ph-radius-lg', `${tokens.radii.lg}px`);
  root.style.setProperty('--ph-shadow-card', tokens.shadow.card);
  root.style.setProperty('--ph-shadow-floating', tokens.shadow.floating);
}

const STORAGE_KEY = 'pulse-hub:theme-id';

export function loadSavedThemeId(): ThemeId {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw && raw in THEMES) {
      return raw as ThemeId;
    }
  } catch {
    // Ignore storage errors
  }
  return 'obsidian';
}

export function saveThemeId(id: ThemeId): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Ignore storage errors
  }
}
