// Single source of truth for which files each Jest project collects.
//
// Both jest.config.mjs (to configure Jest's `projects`) and the
// __tests__/meta/testMatchCoverage.test.ts hygiene guard import from here, so
// the matcher and the "nothing is silently skipped" check can never drift
// apart. See issue #176: a `.test.tsx` under `__tests__/` used to be dropped
// because the matcher only listed `.test.ts`.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Glob patterns relative to the repo root, posix separators.
// The jsdom project owns component/render tests, plus hook tests that need a
// real DOM (e.g. useAutoFocusSearch's focus()/matchMedia assertions).
export const JSDOM_TEST_GLOBS = [
  '__tests__/frontend/components/**/*.test.{ts,tsx}',
  '__tests__/frontend/hooks/**/*.test.{ts,tsx}',
  '__tests__/frontend/workspaceSelection.test.{ts,tsx}',
];
// The node project owns everything else (backend/engine/util tests).
export const NODE_TEST_GLOBS = ['__tests__/**/*.test.{ts,tsx}'];
// The node project must not also run the jsdom-scoped folders (would run twice).
export const NODE_IGNORE_GLOBS = [
  '__tests__/frontend/components/',
  '__tests__/frontend/hooks/',
  '__tests__/frontend/workspaceSelection\\.test\\.(?:ts|tsx)$',
];

const escapeForRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Jest's Windows glob normalizer preserves `\.` as a glob escape. Substituting
// a native <rootDir> containing `\.codex` therefore loses that separator.
// Supply POSIX roots before normalization, and escape regex roots separately.
export function testPatternsForRoot(root) {
  // Jest canonicalizes rootDir before collecting files. Windows TEMP can use
  // an 8.3 alias (RUNNER~1), and managed checkouts can use directory junctions.
  // Match the physical root rather than embedding the caller's alias in globs.
  let physicalRoot = root;
  try { physicalRoot = realpathSync.native(root); } catch (error) {
    // Keep synthetic/nonexistent roots useful to the portable matcher guards.
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  }
  const normalized = physicalRoot.replaceAll('\\', '/').replace(/\/$/, '');
  const globRoot = normalized;
  const regexRoot = escapeForRegExp(normalized);
  return {
    nodeTestMatch: NODE_TEST_GLOBS.map((glob) => `${globRoot}/${glob}`),
    jsdomTestMatch: JSDOM_TEST_GLOBS.map((glob) => `${globRoot}/${glob}`),
    nodeTestPathIgnorePatterns: ['/node_modules/', ...NODE_IGNORE_GLOBS.map((pattern) => `${regexRoot}/${pattern}`)],
    isolatedTestPathIgnorePatterns: ISOLATED_TEST_FILES.map((file) => `${regexRoot}/${escapeForRegExp(file)}$`),
    enduringAgentsTestPathIgnorePatterns: [`${regexRoot}/__tests__/enduringAgents/`],
  };
}

// Initialized after the isolated-file contract below.

// Union of every project's collection globs, relative to root (for the guard).
export const ALL_TEST_GLOBS = [...NODE_TEST_GLOBS, ...JSDOM_TEST_GLOBS];

/**
 * Persona history cleanup switches itself on and off, deletes files and survives a killed process, so a release waits
 * for these suites although the other Enduring Agents suites have their own workflow.
 */
export const PERSONA_CLEANUP_TEST_FILES = [
  '__tests__/enduringAgents/personaRuntimeRetention.test.ts',
  '__tests__/enduringAgents/personaRuntimeRetentionSweep.test.ts',
  '__tests__/enduringAgents/personaRuntimeRetentionProcess.test.ts',
  '__tests__/enduringAgents/compactRuntime.test.ts',
];

// ---------------------------------------------------------------------------
// Isolated (process-boundary and intensive integration) stage — issue #457.
//
// These suites spawn real child processes or do sustained filesystem/Git work,
// so they starve (and get starved by) the parallel Jest workers of the default
// run. CI runs them in a dedicated serial job instead of the main one. They are still
// collected by the globs above, so the testMatchCoverage guard keeps working;
// the main run merely *ignores* them when the exclusion switch is on.
// ---------------------------------------------------------------------------
export const ISOLATED_TEST_FILES = [
  '__tests__/mcp/internalServer.test.ts',
  '__tests__/mcp/protectedPackageRunner.test.ts',
  '__tests__/mcp/serverTasks.test.ts',
  '__tests__/scheduler/staticRealBashFlow.test.ts',
  '__tests__/flow/original520OfflineWorkload.test.ts',
  '__tests__/flow/nativeOriginalHost.test.ts',
  // Real 64-flow filesystem admission must not compete with unrelated Jest workers.
  '__tests__/flow/firstDispatchConcurrency.test.ts',
  '__tests__/flow/archiveWriteQuarantineProcess.test.ts',
  // Full-resolution image/archive and 420 MiB transfer probes need dedicated
  // serial resources; keep their original deadlines and memory assertions.
  '__tests__/flow/modelHandlerArchiveMemory.test.ts',
  '__tests__/workspace/snapshotLargeFlow.test.ts',
  '__tests__/model/claudeArchiveMemoryBoundary.test.ts',
  '__tests__/mcp/processBoundary.test.ts',
  '__tests__/mcp/stdioServers.test.ts',
  // A real event server process that the checks kill, restart and hang on purpose.
  '__tests__/mcp/realEventSource.test.ts',
  // A local authorization server, and the official conformance tool once per scenario.
  '__tests__/mcp/oauthReferenceServer.test.ts',
  '__tests__/mcp/mcpClientConformance.test.ts',
  '__tests__/mcp/browserCaptureRecording.test.ts',
  '__tests__/packages/workspaceMcpTransfer.test.ts',
  // Real local servers with a secret setting, across a restart and the approval update (#1337).
  '__tests__/mcp/secretEnvApprovalPath.test.ts',
  '__tests__/snapshot/ShadowRepoService.test.ts',
  // Real bundled Codex processes; the cancellation checks count processes.
  '__tests__/model/codexStandIn.test.ts',
  // Real bundled Claude Code processes against the Anthropic stand-in; every
  // check counts the Claude Code processes left after its turn.
  '__tests__/model/claudeCodeStandIn.test.ts',
  '__tests__/chat/claudeFlowStandIn.test.ts',
  // The official Antigravity CLI: one long-running agy and a worker process per conversation.
  '__tests__/model/antigravityCliIntegration.test.ts',
  ...PERSONA_CLEANUP_TEST_FILES,
];

// Environment switch consulted by jest.config.mjs. scripts/run-local-jest.cjs
// sets it when invoked with --exclude-isolated-suites (cross-platform: npm
// scripts cannot portably prefix `VAR=value`).
export const EXCLUDE_ISOLATED_SUITES_ENV = 'FLUJO_JEST_EXCLUDE_ISOLATED_SUITES';
// Enduring Agents has its own manual workflow and is not a release prerequisite.
export const EXCLUDE_ENDURING_AGENTS_ENV = 'FLUJO_JEST_EXCLUDE_ENDURING_AGENTS';

export const { nodeTestMatch, jsdomTestMatch, nodeTestPathIgnorePatterns, isolatedTestPathIgnorePatterns, enduringAgentsTestPathIgnorePatterns } =
  testPatternsForRoot(fileURLToPath(new URL('.', import.meta.url)));

export function shouldExcludeIsolatedSuites(env = process.env) {
  return /^(?:1|true|yes|on)$/i.test(env[EXCLUDE_ISOLATED_SUITES_ENV] ?? '');
}

export function shouldExcludeEnduringAgents(env = process.env) {
  return /^(?:1|true|yes|on)$/i.test(env[EXCLUDE_ENDURING_AGENTS_ENV] ?? '');
}
