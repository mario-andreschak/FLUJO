// Resolve Next from this checkout explicitly. Bare package resolution walks up
// parent directories, which made nested isolated worktrees silently borrow the
// host FLUJO repository's Next/Jest toolchain when their own install was absent.
import nextJest from "./node_modules/next/jest.js";
import {
  isolatedTestPathIgnorePatterns,
  jsdomTestMatch,
  nodeTestMatch,
  nodeTestPathIgnorePatterns,
  shouldExcludeIsolatedSuites,
  enduringAgentsTestPathIgnorePatterns,
  shouldExcludeEnduringAgents,
} from "./jest.testMatch.mjs";

// next/jest wires up the SWC transform (so .ts/.tsx need no extra toolchain),
// loads next.config + .env, and mocks CSS/asset imports.
const createJestConfig = nextJest({ dir: "./" });

// Shared across both projects: the "@/" alias.
const moduleNameMapper = {
  '^@flujo-ai/avatar-sdk/(native-voice|world)$': '<rootDir>/node_modules/@flujo-ai/avatar-sdk/dist/$1.js',
  '^@flujo-ai/avatar-sdk/eyes$': '<rootDir>/node_modules/@flujo-ai/avatar-sdk/dist/index.js',
  // A page loads the words of its language. Tests have all languages at once. SWC has made "@/" relative before.
  "^\\.{1,2}/(.*/)?loadedWords$": "<rootDir>/__tests__/helpers/allWords.ts",
  "^@/(.*)$": "<rootDir>/src/$1",
  "^uuid$": "<rootDir>/__tests__/uuidJestAdapter.ts",
  // unpdf's CommonJS entry loads PDF.js with a native import(), which Jest's
  // CommonJS mode cannot run. Its ESM files are transformed like the others.
  "^unpdf$": "<rootDir>/node_modules/unpdf/dist/index.mjs",
  "^unpdf/pdfjs$": "<rootDir>/node_modules/unpdf/dist/pdfjs.mjs",
  // A script FACTORY's job board imports for its cloud part. It ends in a
  // top-level await, which Jest's CommonJS mode cannot run.
  "/scripts/watch-pilot\\.mjs$": "<rootDir>/__tests__/ultrateam/watchPilotAdapter.ts",
  // Direct backend compatibility tests retain their existing mocked policy
  // modules; subprocess tests still load the compiled standalone package.
  "^@flujo-ai/mcp-shared$": "<rootDir>/__tests__/mcp/mcpSharedJestAdapter.ts",
  // mcp-stdio-oauth is ESM-only and intentionally exposes import conditions.
  // Jest transforms tests to CommonJS, so resolve its documented subpaths to
  // the package artifacts; Next's transpilePackages setting handles the ESM.
  "^mcp-stdio-oauth/(client|protocol)$":
    "<rootDir>/node_modules/mcp-stdio-oauth/dist/$1/index.js",
  "^mcp-stdio-oauth/client/transport$":
    "<rootDir>/node_modules/mcp-stdio-oauth/dist/client/transport.js",
  "^@modelcontextprotocol/ext-tasks/(client|core|core/v1|core/v2|receiver)$":
    "<rootDir>/node_modules/@modelcontextprotocol/ext-tasks/dist/$1/index.js",
  // NodeNext source imports retain their runtime .js suffix. During tests the
  // colocated source is still TypeScript, so let Jest resolve the same relative
  // path with its transformed extension.
  "^(\\.{1,2}/.*)\\.js$": "$1",
};

const transform = { "\\.words$": "<rootDir>/__tests__/helpers/wordFileTransform.cjs" };

// Packages that ship ESM-only builds and are pulled in (directly or
// transitively) by code under test — chokidar v4+ and its readdirp v5+
// dependency from file-watch triggers, plus the MCP Apps browser bridge.
//
// next/jest hard-codes a leading "/node_modules/(?!(<transpilePackages>)/)"
// ignore pattern and only APPENDS whatever a caller passes in. Because
// transformIgnorePatterns is OR-ed, an extra pattern can never re-enable
// transformation for a package the generated pattern already ignored. So we
// widen that generated allowlist instead of appending to it.
const esmOnlyTestPackages = [
  "chokidar",
  "readdirp",
  "@modelcontextprotocol/ext-apps",
  // SDK2's CommonJS client resolves this package's ESM browser build in jsdom.
  "pkce-challenge",
  "@modelcontextprotocol/ext-tasks",
  "unpdf",
  // The official A2A library signs cards with it.
  "jose",
  // The Antigravity CLI's ACP client library (ESM only).
  "@agentclientprotocol/sdk",
  // The Codex SDK, run for real against the model stand-in.
  "@openai/codex-sdk",
  // The job board of AI teams.
  "flujo-factory",
  // The agent builder's flow canvas: xyflow 13 and the d3 modules it uses.
  "@xyflow/react",
  "@xyflow/system",
  "d3-[^/]+",
  // Property-based tests: fast-check 5 ships only ESM.
  "fast-check",
];

function allowEsmOnlyPackages(patterns = []) {
  return patterns.map((pattern) =>
    pattern.replace(
      /\(\?!\(([^)]*)\)\/\)/,
      (_match, allowed) =>
        `(?!(${allowed}|${esmOnlyTestPackages.join("|")})/)`,
    ),
  );
}

// Crawl only application/test sources and the five first-party workspaces.
// Runtime data may contain cloned FLUJO repositories (and therefore duplicate
// package names), while user-installed MCP servers are independent projects.
const roots = [
  "<rootDir>/src",
  "<rootDir>/__tests__",
  "<rootDir>/mcp-servers/bash",
  "<rootDir>/mcp-servers/browser",
  "<rootDir>/mcp-servers/filesystem",
  "<rootDir>/mcp-servers/flujo",
  "<rootDir>/mcp-servers/shared",
];

// The fast backend/engine suite. Runs under node (no DOM). Collects every
// __tests__ file (.ts AND .tsx — issue #176) EXCEPT the jsdom-scoped
// component-test folder, which the jsdom project owns.
const nodeProject = {
  displayName: "node",
  testEnvironment: "node",
  roots,
  // Redirect the conversation-log store to a temp dir so bus emissions in
  // tests never write JSONL files into the repo's db/.
  setupFilesAfterEnv: ["<rootDir>/jest.setup.ts"],
  moduleNameMapper,
  transform,
  testMatch: nodeTestMatch,
  testPathIgnorePatterns: nodeTestPathIgnorePatterns,
};

// React component/render tests. Real DOM via jsdom + Testing Library.
const jsdomProject = {
  displayName: "jsdom",
  testEnvironment: "<rootDir>/jest.environment.jsdom.cjs",
  roots,
  setupFilesAfterEnv: [
    "<rootDir>/jest.setup.ts",
    "<rootDir>/jest.setup.jsdom.ts",
  ],
  // Explicit CSS/asset mocks in case next/jest's defaults are not applied
  // per-project; the "@/" alias is listed first so it wins.
  moduleNameMapper: {
    ...moduleNameMapper,
    "^.+\\.(css|scss|sass|less)$": "identity-obj-proxy",
    "^.+\\.(png|jpg|jpeg|gif|webp|avif|svg)$":
      "<rootDir>/__tests__/frontend/components/fileMock.js",
  },
  transform,
  testMatch: jsdomTestMatch,
};

// next/jest is applied per project so each keeps the SWC transform + env
// loading while choosing its own environment.
async function buildConfig() {
  const node = await createJestConfig(nodeProject)();
  const jsdom = await createJestConfig(jsdomProject)();
  // Issue #457: the CI "test" job hands the child-process suites to a separate
  // serial job, so they neither flake under worker contention nor slow the
  // main run. Local `npm test` is unaffected unless the switch is set.
  const excludeIsolated = shouldExcludeIsolatedSuites();
  const excludeEnduringAgents = shouldExcludeEnduringAgents();
  for (const project of [node, jsdom]) {
    project.transformIgnorePatterns = allowEsmOnlyPackages(
      project.transformIgnorePatterns,
    );
    if (excludeIsolated) {
      project.testPathIgnorePatterns = [
        ...(project.testPathIgnorePatterns ?? []),
        ...isolatedTestPathIgnorePatterns,
      ];
    }
    if (excludeEnduringAgents) {
      project.testPathIgnorePatterns = [
        ...(project.testPathIgnorePatterns ?? []),
        ...enduringAgentsTestPathIgnorePatterns,
      ];
    }
  }
  return {
    globalSetup: "<rootDir>/jest.globalSetup.cjs",
    globalTeardown: "<rootDir>/jest.globalTeardown.cjs",
    // Recycle accumulated test heaps between completed files. The serial
    // process stage and each test's workload and deadlines remain unchanged.
    workerIdleMemoryLimit: "1GB",
    projects: [node, jsdom],
  };
}

export default buildConfig;
