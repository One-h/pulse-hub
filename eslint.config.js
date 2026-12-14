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

const PREVIEW_LAYER_PATTERNS = [
  {
    group: [
      '@platform/preview',
      '@platform/preview/*',
      '@platform/preview/**',
      '**/platform/preview',
      '**/platform/preview/**',
    ],
    message:
      'features/ and app/ must not import @platform/preview directly; use @platform/api or @platform/events instead (#404).',
  },
];

const NO_DYNAMIC_TAURI_IMPORT_SYNTAX = {
  selector: 'ImportExpression[source.value=/^@tauri-apps\\/api/]',
  message: 'Use @platform/* instead of dynamically importing @tauri-apps/api.',
};

const NO_TAURI_RUNTIME_SYNTAX = {
  selector: 'Identifier[name="isTauriRuntime"]',
  message:
    'features/ and app/ must not branch on isTauriRuntime(); use @platform/api / @platform/events transport (or getRuntimeMode() only for explicit UI mode badges) (#404).',
};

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

const CANVAS_FORBIDDEN_FEATURE_PATTERNS = [
  {
    group: ['@features', '@features/*', '@features/**'],
    message: 'L0 canvas must not import any @features/* module (docs/layering.md §9.5, #406).',
  },
  ...FEATURE_DOMAINS.filter((name) => name !== 'canvas').map((other) => ({
    group: [
      `../${other}`,
      `../${other}/*`,
      `../${other}/**`,
      `../../${other}`,
      `../../${other}/*`,
      `../../${other}/**`,
      `../../../${other}`,
      `../../../${other}/*`,
      `../../../${other}/**`,
      `**/features/${other}`,
      `**/features/${other}/*`,
      `**/features/${other}/**`,
    ],
    message: `L0 canvas must not import features/${other} via relative path (#406).`,
  })),
];

const NO_CANVAS_DYNAMIC_FEATURE_IMPORT_SYNTAX = {
  selector: 'ImportExpression[source.value=/^@features\\//]',
  message: 'L0 canvas must not dynamically import @features/* (#406).',
};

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
      'no-restricted-syntax': ['error', NO_DYNAMIC_TAURI_IMPORT_SYNTAX],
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
  // Boundary rule (#404): features/ root files cannot import @platform/preview or branch on isTauriRuntime
  {
    files: ['src/features/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [...TAURI_API_PATTERNS, ...PREVIEW_LAYER_PATTERNS, ...APP_LAYER_PATTERNS],
        },
      ],
      'no-restricted-syntax': [
        'error',
        NO_DYNAMIC_TAURI_IMPORT_SYNTAX,
        NO_TAURI_RUNTIME_SYNTAX,
      ],
    },
  },
  // Boundary rule: features/<x>/ cannot import features/<y>/** internals, app/, or @platform/preview
  // Additionally, L0 features/canvas/ cannot import ANY other feature (#406).
  ...FEATURE_DOMAINS.map((feature) => ({
    files: [`src/features/${feature}/**/*.{ts,tsx}`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...TAURI_API_PATTERNS,
            ...PREVIEW_LAYER_PATTERNS,
            ...APP_LAYER_PATTERNS,
            ...(feature === 'canvas'
              ? CANVAS_FORBIDDEN_FEATURE_PATTERNS
              : createCrossFeatureInternalPatterns(feature)),
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        NO_DYNAMIC_TAURI_IMPORT_SYNTAX,
        NO_TAURI_RUNTIME_SYNTAX,
        ...(feature === 'canvas' ? [NO_CANVAS_DYNAMIC_FEATURE_IMPORT_SYNTAX] : []),
      ],
    },
  })),
  // Boundary rule (#404): app/ cannot import @platform/preview or branch on isTauriRuntime
  {
    files: ['src/app/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [...TAURI_API_PATTERNS, ...PREVIEW_LAYER_PATTERNS],
        },
      ],
      'no-restricted-syntax': [
        'error',
        NO_DYNAMIC_TAURI_IMPORT_SYNTAX,
        NO_TAURI_RUNTIME_SYNTAX,
      ],
    },
  },
  // Boundary rule: nothing outside src/main.tsx and src/app/** may import app/
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/main.tsx',
      'src/app/**',
      'src/platform/**',
      'src/shared/**',
      'src/features/**',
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
