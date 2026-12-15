import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const FEATURE_LAYERS = {
  canvas: 0,
  widgets: 1,
  artifacts: 2,
  agent: 3,
  notifications: 4,
  search: 4,
  hitl: 4,
  desktop: 4,
  settings: 5,
};

const FEATURE_DOMAINS = Object.keys(FEATURE_LAYERS);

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
      'features/ and app/ must not import @platform/preview directly; use @platform/api or @platform/events instead.',
  },
];

const ALL_FEATURE_INTERNAL_PATTERNS = FEATURE_DOMAINS.map((feature) => ({
  group: [
    `@features/${feature}/*`,
    `@features/${feature}/**`,
    `**/features/${feature}/*`,
    `**/features/${feature}/**`,
  ],
  message: `Cross-boundary imports into features/${feature} must go through @features/${feature} (its index.ts).`,
}));

const NO_DYNAMIC_TAURI_IMPORT_SYNTAX = {
  selector: 'ImportExpression[source.value=/^@tauri-apps\\/api/]',
  message: 'Use @platform/* instead of dynamically importing @tauri-apps/api.',
};

const NO_TAURI_RUNTIME_SYNTAX = {
  selector: 'Identifier[name="isTauriRuntime"]',
  message:
    'features/ and app/ must not branch on isTauriRuntime(); use @platform/api / @platform/events transport.',
};

const NO_DYNAMIC_PREVIEW_IMPORT_SYNTAX = {
  selector: 'ImportExpression[source.value=/(?:^@platform\\/preview|\\bplatform\\/preview)/]',
  message: 'features/ and app/ must not dynamically import platform/preview.',
};

const NO_DIRECT_NETWORK_SYNTAX = [
  {
    selector: 'CallExpression[callee.name="fetch"]',
    message: 'Direct fetch() calls are forbidden in app/ and features/; route through @platform/api.',
  },
  {
    selector:
      'CallExpression[callee.type="MemberExpression"][callee.property.name="fetch"][callee.object.name=/^(?:window|globalThis|self)$/]',
    message: 'Direct fetch() calls are forbidden in app/ and features/; route through @platform/api.',
  },
  {
    selector: 'NewExpression[callee.name="WebSocket"]',
    message:
      'Direct new WebSocket() calls are forbidden in app/ and features/; route through @platform/events or @platform/api.',
  },
  {
    selector:
      'NewExpression[callee.type="MemberExpression"][callee.property.name="WebSocket"][callee.object.name=/^(?:window|globalThis|self)$/]',
    message:
      'Direct new WebSocket() calls are forbidden in app/ and features/; route through @platform/events or @platform/api.',
  },
  {
    selector: 'NewExpression[callee.name="XMLHttpRequest"]',
    message:
      'Direct XMLHttpRequest usage is forbidden in app/ and features/; route through @platform/api.',
  },
  {
    selector:
      'NewExpression[callee.type="MemberExpression"][callee.property.name="XMLHttpRequest"][callee.object.name=/^(?:window|globalThis|self)$/]',
    message:
      'Direct XMLHttpRequest usage is forbidden in app/ and features/; route through @platform/api.',
  },
];

const NO_DIRECT_NETWORK_GLOBALS = [
  {
    name: 'fetch',
    message: 'Direct network access (fetch) is forbidden in app/ and features/; route through @platform/api.',
  },
  {
    name: 'WebSocket',
    message:
      'Direct network access (WebSocket) is forbidden in app/ and features/; route through @platform/events or @platform/api.',
  },
  {
    name: 'XMLHttpRequest',
    message:
      'Direct network access (XMLHttpRequest) is forbidden in app/ and features/; route through @platform/api.',
  },
];

function createFeatureDependencyPatterns(currentFeature) {
  const currentLevel = FEATURE_LAYERS[currentFeature];
  const patterns = [];

  for (const other of FEATURE_DOMAINS) {
    if (other === currentFeature) continue;
    const otherLevel = FEATURE_LAYERS[other];

    if (currentLevel <= otherLevel) {
      const relation = currentLevel === otherLevel ? 'same-layer' : 'upward';
      patterns.push({
        group: [
          `@features/${other}`,
          `@features/${other}/*`,
          `@features/${other}/**`,
          `../${other}`,
          `../${other}/*`,
          `../${other}/**`,
          `../../${other}`,
          `../../${other}/*`,
          `../../${other}/**`,
          `../../../${other}`,
          `../../../${other}/*`,
          `../../../${other}/**`,
          `../../../../${other}`,
          `../../../../${other}/*`,
          `../../../../${other}/**`,
          `**/features/${other}`,
          `**/features/${other}/*`,
          `**/features/${other}/**`,
        ],
        message: `Forbidden ${relation} dependency: ${currentFeature} (L${currentLevel}) cannot import ${other} (L${otherLevel}) (docs/layering.md §9.5).`,
      });
    } else {
      patterns.push({
        group: [
          `@features/${other}/*`,
          `@features/${other}/**`,
          `**/features/${other}/*`,
          `**/features/${other}/**`,
          `../${other}/*`,
          `../${other}/**`,
          `../../${other}/*`,
          `../../${other}/**`,
          `../../../${other}/*`,
          `../../../${other}/**`,
          `../../../../${other}/*`,
          `../../../../${other}/**`,
        ],
        message: `features/${currentFeature} must import @features/${other} (its index.ts) rather than internal paths of features/${other}.`,
      });
    }
  }

  return patterns;
}

function createDynamicFeatureRules(currentFeature) {
  const currentLevel = FEATURE_LAYERS[currentFeature];
  const disallowed = FEATURE_DOMAINS.filter(
    (other) => other !== currentFeature && currentLevel <= FEATURE_LAYERS[other],
  );
  const allowedLower = FEATURE_DOMAINS.filter(
    (other) => other !== currentFeature && currentLevel > FEATURE_LAYERS[other],
  );

  const rules = [];
  if (disallowed.length > 0) {
    const pattern = new RegExp(`^@features/(?:${disallowed.join('|')})(?:/|$)`);
    rules.push({
      selector: `ImportExpression[source.value=${pattern}]`,
      message: `${currentFeature} (L${currentLevel}) must not dynamically import same-layer or higher-layer @features/* modules.`,
    });
  }
  if (allowedLower.length > 0) {
    const internalPattern = new RegExp(`^@features/(?:${allowedLower.join('|')})/`);
    rules.push({
      selector: `ImportExpression[source.value=${internalPattern}]`,
      message: `${currentFeature} must dynamically import @features/<lower> barrel rather than internal subpaths.`,
    });
  }
  return rules;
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
  // Boundary rule: features/ root files cannot import @platform/preview, app/, or branch on isTauriRuntime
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
        NO_DYNAMIC_PREVIEW_IMPORT_SYNTAX,
        NO_TAURI_RUNTIME_SYNTAX,
        ...NO_DIRECT_NETWORK_SYNTAX,
      ],
      'no-restricted-globals': ['error', ...NO_DIRECT_NETWORK_GLOBALS],
    },
  },
  // Boundary rule: strict L0-L5 unidirectional feature layering + barrel-only cross-feature imports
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
            ...createFeatureDependencyPatterns(feature),
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        NO_DYNAMIC_TAURI_IMPORT_SYNTAX,
        NO_DYNAMIC_PREVIEW_IMPORT_SYNTAX,
        NO_TAURI_RUNTIME_SYNTAX,
        ...NO_DIRECT_NETWORK_SYNTAX,
        ...createDynamicFeatureRules(feature),
      ],
      'no-restricted-globals': ['error', ...NO_DIRECT_NETWORK_GLOBALS],
    },
  })),
  // Boundary rule: app/ cannot import @platform/preview, branch on isTauriRuntime, or bypass feature barrels
  {
    files: ['src/app/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...TAURI_API_PATTERNS,
            ...PREVIEW_LAYER_PATTERNS,
            ...ALL_FEATURE_INTERNAL_PATTERNS,
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        NO_DYNAMIC_TAURI_IMPORT_SYNTAX,
        NO_DYNAMIC_PREVIEW_IMPORT_SYNTAX,
        NO_TAURI_RUNTIME_SYNTAX,
        ...NO_DIRECT_NETWORK_SYNTAX,
      ],
      'no-restricted-globals': ['error', ...NO_DIRECT_NETWORK_GLOBALS],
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
