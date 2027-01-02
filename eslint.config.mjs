import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';
import flujo from './tooling/eslint-plugin-flujo/index.mjs';

// docs/corrections/file-retries-use-shared-helper.md
const NO_RETRY_AT_EVERY_LEVEL = {
  selector: "CallExpression:not([callee.name='rmSync'], [callee.property.name='rmSync']) > ObjectExpression:has(> Property[key.name='recursive']) > Property[key.name='maxRetries']",
  message: 'maxRetries tries again at every level of a folder: one program that still works deep inside keeps this going for hours. Use removeFolder from bin/remove-folder.mjs.',
};

export default defineConfig([
  // Unused eslint-disable comments are an error, not a warning (issue #457):
  // stale directives silently hide the day a rule starts mattering again, and
  // the CI lint job runs with --max-warnings=0 anyway.
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
  },
  ...nextVitals,
  ...nextTypescript,
  globalIgnores([
    'mcp-servers/**/*',
    '.next/**/*',
    'output/**/*',
    'userdata/**/*',
    'versions/**/*',
  ]),
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    languageOptions: {
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    settings: {
      'import/parsers': {
        '@typescript-eslint/parser': ['.ts', '.tsx'],
      },
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: './tsconfig.json',
        },
        node: {
          extensions: ['.js', '.jsx', '.ts', '.tsx'],
        },
      },
    },
    rules: {
      // TypeScript is the source of truth for the MCP SDK's wildcard exports.
      'import/no-unresolved': ['error', { ignore: ['^@modelcontextprotocol/sdk/'] }],
      // TypeScript validates named type/value exports more accurately than
      // eslint-plugin-import across modern conditional package exports.
      'import/named': 'off',
      'import/default': 'error',
      'import/namespace': 'error',
      'import/export': 'error',
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': 'off',
      'react-hooks/exhaustive-deps': 'off',
      // Compiler-only rules stay off until FLUJO enables the React Compiler.
      // The rules that catch effect and ref misuse are switched on for src/
      // below; older code is listed in eslint-suppressions.json.
      'react-hooks/static-components': 'off',
      'react-hooks/use-memo': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/incompatible-library': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/globals': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/error-boundaries': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/set-state-in-render': 'off',
      'react-hooks/unsupported-syntax': 'off',
      'react-hooks/config': 'off',
      'react-hooks/gating': 'off',
      'react/no-unescaped-entities': 'off',
      'prefer-const': 'warn',
      // Duplicate-detection (issue #457). The Next/typescript-eslint presets
      // leave both of these disabled: `no-dupe-keys` is only in
      // eslint:recommended (never extended here) and `no-redeclare` is turned
      // off by typescript-eslint's eslint-recommended layer in favour of
      // ts(2451). A duplicated key in a jest.mock() factory and a duplicated
      // `const` in a test file both shipped to main because nothing flagged
      // them, so enable the TypeScript-aware equivalents explicitly.
      'no-dupe-keys': 'error',
      '@typescript-eslint/no-redeclare': 'error',
    },
  },
  {
    files: [
      'src/backend/services/enduringAgents/activityRuntime.ts',
      'src/backend/services/enduringAgents/personaDispatcher.ts',
      'src/backend/services/enduringAgents/runtimeEvents.ts',
      'src/backend/services/enduringAgents/runtimeLock.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']", message: 'Use the Persona runtime clock seam.' },
        { selector: "CallExpression[callee.object.name='performance'][callee.property.name='now']", message: 'Use the Persona runtime clock seam.' },
        { selector: "CallExpression[callee.name='setTimeout']", message: 'Use the Persona runtime clock seam.' },
        { selector: "CallExpression[callee.name='setInterval']", message: 'Use the Persona runtime clock seam.' },
      ],
    },
  },
  {
    // docs/corrections/what-came-first-is-never-read-from-the-computers-clock.md
    files: ['addressNotices', 'reachReports', 'relayPauses', 'routes'].map((name) => `src/backend/services/fleet/${name}.ts`),
    rules: {
      'no-restricted-properties': ['error', {
        object: 'Date', property: 'now',
        message: "The computer's clock can be set back. Measure with performance.now(); a time a person sees is new Date().toISOString().",
      }],
    },
  },
  {
    // Corrections become checks (AGENTS.md). Each rule here replaced a review
    // comment that kept coming back. Code that already breaks a rule is listed
    // in eslint-suppressions.json; that list may only shrink
    // (scripts/check-lint-ratchet.mjs).
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    plugins: { flujo },
    rules: {
      'flujo/no-workaround-comment': 'error',
      'flujo/disable-needs-reason': 'error',
      'flujo/no-double-cast': 'error',
      'flujo/no-node-vm': 'error',
      'flujo/no-server-actions': 'error',
      'flujo/no-sync-child-process': 'error',
      'flujo/no-sync-fs': 'error',
      'flujo/no-unbounded-child-wait': 'error',
      'flujo/single-tool-approval-gate': 'error',
      'flujo/mcp-feature-defaults': 'error',
      'flujo/lazy-load-needs-boundary': 'error',
      'flujo/action-icons-from-table': 'error',
      'flujo/no-literal-output-cap': 'error',
      'flujo/visually-hidden-from-mui': 'error',
      'flujo/wheel-stop-through-listener': 'error',
      'flujo/hide-react-flow-attribution': 'error',
      '@typescript-eslint/ban-ts-comment': ['error', {
        'ts-expect-error': 'allow-with-description',
        'ts-ignore': true,
        'ts-nocheck': true,
        'ts-check': false,
        minimumDescriptionLength: 10,
      }],
      'react-hooks/set-state-in-effect': 'error',
      'react-hooks/set-state-in-render': 'error',
      'react-hooks/refs': 'error',
      'react-hooks/immutability': 'error',
      'react-hooks/purity': 'error',
      'react-hooks/globals': 'error',
      'react-hooks/static-components': 'error',
      'react-hooks/use-memo': 'error',
      'react-hooks/error-boundaries': 'error',
    },
  },
  {
    // The texts of all languages were half of what a page sent (one-language-per-page.md), and they made the first look
    // at the tickets stop everything (#2119).
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/frontend/i18n/**', 'src/frontend/contexts/I18nContext.tsx'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: [{
          name: 'flujo-factory/team',
          importNames: ['FactoryTeam'],
          allowTypeImports: true,
          message: 'Each look at a board opens files, and on a slow disk all of FLUJO stands still for as long (#1972). BesideTeam has the same methods and works beside.',
        }, {
          name: 'flujo-factory/workflows',
          importNames: ['FactoryWorkflow'],
          allowTypeImports: true,
          message: 'It opens the board of a team in the thread that answers everybody, and on a slow disk all of FLUJO stands still for as long (#1972). Ask BesideTeam; what it does not offer yet is added to flujo-factory.',
        }, {
          name: 'react-markdown',
          allowTypeImports: true,
          message: 'A text names pictures by their address, and loading one sends that address to its website, with whatever words of the chat an AI was talked into putting there. `Markdown` from @/frontend/components/ui/Markdown loads nothing by itself.',
        }, {
          name: 'node:sqlite',
          allowTypeImports: true,
          message: 'Each question to a database waits for the disk, and on a slow one all of FLUJO stands still for as long (#1972). Ask it in a thread of its own, as earlierFilesWorker does; for the board of a team ask BesideTeam.',
        }],
        patterns: [{
          group: ['**/i18n/loadedWords'],
          message: "Here are the words an open page has loaded, so on the server there are none. A page shows them with `useI18n()`. The server translates with `await import('@/frontend/i18n/messages')`.",
        }, {
          group: ['**/i18n/messages', '**/i18n/catalogs/*', '!**/i18n/catalogs/opening'],
          allowTypeImports: true,
          message: "Here are FLUJO's texts in all languages. A page has those of its own language: show them with `useI18n()`. The server loads them where a text is needed, with `await import('@/frontend/i18n/messages')`; the languages alone are in '@/frontend/i18n/locales'.",
        }],
      }],
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/frontend/components/ui/Field.tsx'],
    plugins: { flujo },
    rules: {
      'flujo/field-with-label-above': 'error',
    },
  },
  {
    files: ['src/frontend/chat/**/*.{js,jsx,ts,tsx}'],
    plugins: { flujo },
    rules: {
      'flujo/chat-folder-imports': 'error',
    },
  },
  {
    // These files are generated from flujo-avatar and kept byte for byte
    // (src/vendor/avatar/PROVENANCE.json, checked by
    // __tests__/architecture/vendorAvatarProvenance.test.ts). Fix them in
    // flujo-avatar and resync instead of editing the copy.
    files: [
      'src/vendor/avatar/client/Eyes.tsx',
      'src/vendor/avatar/client/nativeRouterPlayback.ts',
      'src/vendor/avatar/client/useNativeRouterVoice.ts',
      'src/vendor/avatar/client/usePocketSpeech.ts',
    ],
    rules: {
      'react-hooks/refs': 'off',
      'flujo/no-double-cast': 'off',
    },
  },
  {
    // Webpack bundles every module under src/, .mjs and .cjs included (#1641).
    files: ['src/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'],
    plugins: { flujo },
    rules: {
      'flujo/create-require-through-reflect': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/utils/mcp/startupFailureHint.ts'],
    rules: {
      'flujo/no-adhoc-startup-error-match': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/utils/transientFileRetry.ts'],
    rules: {
      'flujo/no-hand-rolled-file-retry': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/utils/newFolder.ts'],
    rules: {
      'flujo/new-folder-through-helper': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/utils/realpath.ts'],
    rules: {
      'flujo/realpath-through-helper': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/frontend/utils/copyText.ts'],
    rules: {
      'flujo/copy-through-helper': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/utils/freeMemory.ts'],
    rules: {
      'flujo/free-memory-through-helper': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    rules: {
      'flujo/no-endless-file-copy': 'error',
    },
  },
  {
    // Antigravity is reached only through the official agy (#1478, Antigravity terms section 6).
    files: ['src/**/*.{js,jsx,ts,tsx}', 'bin/**/*.{js,cjs,mjs}'],
    plugins: { flujo },
    rules: {
      'flujo/no-agy-credential-access': 'error',
    },
  },
  {
    files: ['src/app/**/route.{js,ts}'],
    rules: {
      'flujo/route-origin-through-helper': 'error',
      'flujo/route-request-required': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/backend/services/websites/door.ts'],
    rules: {
      'flujo/websites-through-door': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/utils/privateFileMode.ts'],
    rules: {
      'flujo/owner-only-mode-through-helper': 'error',
    },
  },
  {
    files: ['src/backend/services/fleet/**/*.{js,ts}', 'src/app/api/fleet/**/*.{js,ts}'],
    rules: {
      'flujo/fleet-target-from-fixed-origin': 'error',
    },
  },
  {
    files: ['src/app/**/*.{js,ts}', 'src/backend/**/*.{js,ts}', 'src/utils/**/*.{js,ts}'],
    rules: {
      'flujo/json-body-through-helper': 'error',
      'flujo/content-disposition-through-helper': 'error',
      'flujo/conversation-files-through-module': 'error',
    },
  },
  {
    files: ['src/app/**/*.{js,ts}', 'src/backend/**/*.{js,ts}'],
    ignores: ['src/backend/execution/flow/chatSetup/agentOfChat.ts'],
    rules: {
      'flujo/agent-of-chat-through-helper': 'error',
    },
  },
  {
    files: ['src/frontend/**/*.tsx', 'src/app/**/*.tsx', 'src/frontend/**/hooks/**/*.ts'],
    ignores: ['src/frontend/hooks/timing.ts'],
    rules: {
      'flujo/no-raw-timers': 'error',
    },
  },
  {
    files: ['src/frontend/**/*.{ts,tsx}'],
    ignores: [
      'src/frontend/i18n/core.ts',
      'src/frontend/contexts/I18nContext.tsx',
      'src/frontend/components/automations/plan/{DayPlan,MonthGrid}.tsx',
      'src/frontend/components/automations/start/{HowOften,TimeZoneField}.tsx',
      'src/frontend/components/Chat/McpAppFrame.tsx',
      'src/frontend/chat/list/groupName.ts',
      'src/frontend/services/statistics/index.ts',
      'src/frontend/utils/{automationText,timeZones}.ts',
    ],
    rules: {
      'flujo/date-time-through-helper': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/utils/process/processAlive.ts', 'src/vendor/**'],
    rules: {
      'flujo/process-alive-through-helper': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/utils/oneAfterTheOther.ts', 'src/vendor/**'],
    rules: {
      'flujo/queue-through-helper': 'error',
      'flujo/handoff-name-through-helper': 'error',
    },
  },
  {
    files: ['src/frontend/**/*.{ts,tsx}', 'src/app/**/*.{ts,tsx}'],
    ignores: ['src/frontend/hooks/useOnReturn.ts'],
    rules: {
      'flujo/person-returns-through-helper': 'error',
    },
  },
  {
    files: ['src/{app,frontend}/**/*.{ts,tsx}'],
    ignores: ['src/frontend/hooks/useSearchOf.ts', 'src/frontend/utils/onTop.ts'],
    rules: {
      'flujo/address-through-helper': 'error',
    },
  },
  {
    files: ['src/{app,frontend}/**/*.{ts,tsx}'],
    ignores: ['src/frontend/utils/keyboard.ts'],
    rules: {
      'flujo/letter-keys-through-helper': 'error',
    },
  },
  {
    files: ['src/{app,frontend}/**/*.tsx'],
    ignores: ['src/frontend/components/ui/MenuHeading.tsx'],
    rules: {
      'flujo/heard-as-seen': 'error',
    },
  },
  {
    files: ['src/app/**/*.tsx', 'src/frontend/components/**/*.tsx', 'src/frontend/chat/**/*.tsx', 'src/frontend/appViews/**/*.tsx'],
    rules: {
      'flujo/no-cut-text-without-full-text': 'error',
      'flujo/no-floating-over-content': 'error',
      'flujo/one-frame-around-pages': 'error',
      'flujo/no-blur-or-slow-motion': 'error',
      'flujo/no-raw-colour-in-ui': 'error',
      'flujo/dialog-through-shell': 'error',
    },
  },
  {
    files: ['src/{app,frontend}/**/*.{ts,tsx}'],
    ignores: ['src/frontend/appViews/{LivingViews.tsx,boxes.ts}', 'src/frontend/components/Chat/lazyAppFrame.tsx'],
    rules: {
      'flujo/views-stay-in-their-box': 'error',
    },
  },
  {
    files: ['src/app/**/*.ts'],
    rules: {
      'flujo/refusal-answered-whole': 'error',
    },
  },
  {
    // FLUJO keeps its own names for steps ("Start Node") and shows them through stepWords.ts.
    // What Ask FLUJO reads is written for the AI, and the API reference for developers.
    files: ['src/frontend/**/*.{ts,tsx}', 'src/app/**/*.tsx'],
    ignores: ['src/frontend/i18n/**', 'src/frontend/**/useAskFlujo*.ts', 'src/frontend/contexts/AskFlujoContext.tsx', 'src/frontend/components/Docs/{apiEndpoints,openApi}.ts'],
    rules: {
      'flujo/reason-through-helper': 'error',
      'flujo/ui-text-from-catalogs': ['error', {
        names: ['FLUJO', 'Flujo', 'flujo', 'FLUJO.COM.CO', 'MCP', 'HTTP', 'KB ·', 'SHA-256:', 'OpenRouter', 'Requesty', 'Antigravity CLI', 'Claude', 'ChatGPT / Codex', 'Azure OpenAI', 'Ollama', 'Ollama:', 'Ollama · OpenRouter · API', 'Claude Code', 'Google Antigravity', 'Start Node', 'Finish Node', 'Signal Node', 'Human step'],
      }],
    },
  },
  {
    // These screens showed English to every language (#1563). Their text now
    // comes from the catalogs in src/frontend/i18n; plain text written
    // straight into the JSX would be English-only again.
    files: [
      'src/frontend/components/AvatarWorld/**/*.tsx',
      'src/frontend/components/HarnessLab/**/*.tsx',
      'src/frontend/components/Tour/**/*.tsx',
      'src/frontend/components/Settings/**/*.tsx',
      'src/frontend/components/Help/**/*.tsx',
      'src/frontend/components/WorkspaceBootstrap.tsx',
      'src/app/owner/login/**/*.tsx',
      'src/frontend/components/FirstOwnerPairing.tsx',
    ],
    rules: {
      'react/jsx-no-literals': ['error', { noStrings: false, allowedStrings: ['·', '—', '–', '/', '(', ')', ':', '.', '…', '×', '%', '% ·', '+', '-', '|', '•', '→', '←', '✓', 's', 's ·', 'v', 'F', '/ 4', 'SHA-256:', 'KB ·', '↗', '↻', '↑', '↓', '↩', '· ↩', '＋', '◌', '◈', '···', 'FLUJO', 'flujo', 'Ollama · OpenRouter · API'] }],
    },
  },
  {
    // docs/corrections/a-saved-setting-never-turns-old-again.md
    files: ['scripts/**/*.{js,cjs,mjs}'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: "CallExpression[callee.property.name='waitForFunction'] > :function[async=true]",
        message: 'waitForFunction goes on at once with an async function, because a promise counts as true. Ask again and again with page.evaluate: waitUntilTrue in scripts/flujo-drive.mjs, or expect.poll in a Playwright test.',
      }, NO_RETRY_AT_EVERY_LEVEL],
    },
  },
  {
    files: ['{bin,desktop,e2e}/**/*.{js,cjs,mjs,ts}'],
    rules: { 'no-restricted-syntax': ['error', NO_RETRY_AT_EVERY_LEVEL] },
  },
  {
    // TypeScript finds a name nobody defined or imported in src and the tests; nothing else does in plain scripts.
    files: ['{scripts,bin,githubpages,desktop,e2e}/**/*.{js,cjs,mjs}'],
    languageOptions: { globals: nextVitals.find((config) => config.languageOptions?.globals).languageOptions.globals },
    rules: {
      'no-undef': 'error',
    },
  },
  {
    // CommonJS bootstrap scripts and subprocess fixtures must run before any
    // ESM/Jest resolution exists, so require() is the only option there.
    files: ['**/*.cjs', 'scripts/**/*.js'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  {
    // Test files legitimately use require() for lazy/isolated module loading
    // inside jest.mock factories, and inline mock components have no display
    // name by design.
    files: ['__tests__/**/*.{js,jsx,ts,tsx}'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      // Tests deliberately force malformed inputs and partial framework mocks
      // across typed boundaries. Keep that escape hatch test-only; production
      // TypeScript is protected by the error-level rule above.
      '@typescript-eslint/no-explicit-any': 'off',
      'react/display-name': 'off',
    },
  },
  {
    // test-baseline.json is checked on Linux only, so a test skipped there by a platform check
    // needs its intentionalSkips entry before the merge (#1590).
    files: ['__tests__/**/*.{js,jsx,ts,tsx}'],
    plugins: { flujo },
    rules: {
      'flujo/platform-skip-needs-baseline': 'error',
    },
  },
  {
    // A test waits for the event or state it needs, never a fixed time (#1626, #1627).
    files: ['__tests__/**/*.{js,jsx,ts,tsx,cjs,mjs}'],
    plugins: { flujo },
    rules: {
      'flujo/no-fixed-sleep-in-tests': 'error',
      'flujo/test-waits-without-times': 'error',
      'flujo/remove-test-folders-patiently': 'error',
      'flujo/page-tests-share-environment': 'error',
    },
  },
  {
    files: ['__tests__/**/*.{ts,tsx}'],
    ignores: ['__tests__/helpers/isRunning.ts'],
    plugins: { flujo },
    rules: {
      'flujo/process-alive-through-helper': ['error', 'tests'],
    },
  },
]);
