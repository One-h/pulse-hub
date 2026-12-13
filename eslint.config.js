import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const FEATURE_DOMAINS = [
  'canvas',
  'widgets',
  'agent',
  'artifacts',
  'notifications',
  'hitl',
  'search',
  'settings',
  'desktop',
];

/**
 * Legacy directories temporarily exempted from layering import boundaries;
 * scheduled to be removed in #378 after full migration to src/features/.
 * (src/demo/ was removed in #371; src/theme/ and src/i18n/ were removed in #372.)
 */
const LEGACY_ALLOWLIST = [
  'src/canvas-runtime/**',
  'src/components/**',
  'src/hooks/**',
  'src/state/**',
  'src/styles/**',
  'src/widgets/**',
];

const TAURI_API_PATTERNS = [
  {
    group: ['@tauri-apps/api', '@tauri-apps/api/*'],
    message: 'Import from @platform/* instead of @tauri-apps/api directly.',
  },
];

const APP_LAYER_PATTERNS = [
  {
    group: ['@app', '@app/*', '**/app', '**/app/**', '../app', '../app/**', '../../app', '../../app/**'],
    message: 'Only src/main.tsx and src/app/** may import from app/.',
  },
];

const PLATFORM_LAYER_PATTERNS = [
  {
    group: ['@platform', '@platform/*', '**/platform', '**/platform/**', '../platform', '../platform/**', '../../platform', '../../platform/**'],
    message: 'shared/ cannot import from platform/ (docs/layering.md §6).',
  },
];

const FEATURE_LAYER_PATTERNS = [
  {
    group: ['@features', '@features/*', '**/features', '**/features/**', '../features', '../features/**', '../../features', '../../features/**'],
    message: 'Lower layers (shared/ and platform/) cannot import from features/ (docs/layering.md §6).',
  },
];

function createCrossFeatureInternalPatterns(currentFeature) {
  const otherFeatures = FEATURE_DOMAINS.filter((name) => name !== currentFeature);
  return otherFeatures.map((other) => ({
    group: [
      `@features/${other}/*`,
      `**/features/${other}/*`,
      `../${other}/*`,
      `../../${other}/*`,
      `../../../${other}/*`,
    ],
    message: `features/${currentFeature} must import @features/${other} (its index.ts) rather than internal paths of features/${other}.`,
  }));
}

export default tseslint.config(
  { ignores: ['dist', 'src-tauri', 'target', 'node_modules', 'src/contracts/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': 'error',
    },
  },
  // Tauri IPC isolation: only src/platform/** may touch @tauri-apps/api/*
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/platform/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: TAURI_API_PATTERNS }],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^@tauri-apps\\/api/]',
          message: 'Use @platform/* instead of dynamically importing @tauri-apps/api.',
        },
      ],
    },
  },
  // Boundary rule: shared/ cannot import features/, platform/, or app/
  {
    files: ['src/shared/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...TAURI_API_PATTERNS,
            ...FEATURE_LAYER_PATTERNS,
            ...PLATFORM_LAYER_PATTERNS,
            ...APP_LAYER_PATTERNS,
          ],
        },
      ],
    },
  },
  // Boundary rule: platform/ cannot import features/ or app/
  {
    files: ['src/platform/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [...FEATURE_LAYER_PATTERNS, ...APP_LAYER_PATTERNS],
        },
      ],
    },
  },
  // Boundary rule: features/<x>/ cannot import features/<y>/** internals or app/
  ...FEATURE_DOMAINS.map((feature) => ({
    files: [`src/features/${feature}/**/*.{ts,tsx}`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...TAURI_API_PATTERNS,
            ...APP_LAYER_PATTERNS,
            ...createCrossFeatureInternalPatterns(feature),
          ],
        },
      ],
    },
  })),
  // Boundary rule: nothing outside src/main.tsx, src/app/**, and temporary legacy allowlist (#378) may import app/
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/main.tsx',
      'src/app/**',
      'src/platform/**',
      'src/shared/**',
      'src/features/**',
      ...LEGACY_ALLOWLIST,
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [...TAURI_API_PATTERNS, ...APP_LAYER_PATTERNS],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
      },
    },
  },
);
