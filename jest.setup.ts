// Global test setup (setupFilesAfterEnv).
//
// The ExecutionEventBus taps every emitted event into the append-only
// conversation log on disk. Tests all over the suite emit real bus events for
// states registered in FlowExecutor.conversationStates, so without redirection
// they would write JSONL files into the repo's db/conversation-logs/. Point the
// store at a per-process temp directory instead; suites that assert on the log
// (conversationLog.test.ts) set their own directory on top of this.
import os from 'os';
import path from 'path';
import fs from 'fs';
import { TextDecoder, TextEncoder } from 'node:util';
import { expect as jestExpect } from '@jest/globals';
import { setWorkspaceLayoutPreparation } from '@/backend/services/workspace/layoutReadiness';
import { deriveEachKeyOnce } from './__tests__/helpers/derivedKeys';
import { writesDoNotWaitForTheDisk } from './__tests__/helpers/diskWaits';
import { letGoOfEarlierFiles } from './__tests__/helpers/earlierFilesAtRest';
import { pagesLiveOnOneDay } from './__tests__/helpers/pagesLiveOnOneDay';

pagesLiveOnOneDay();

// Backend modules imported by jsdom tests also use the platform UTF-8 codecs.
if (typeof globalThis.TextEncoder === 'undefined') Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder, configurable: true, writable: true });
if (typeof globalThis.TextDecoder === 'undefined') Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true, writable: true });

// This only ends a test that hangs. A busy computer needs many times longer than a free one, and so does Windows to start a program.
jest.setTimeout(120_000);

// A page on a busy computer needs longer than the usual second. What never comes still fails, with a picture of the page.
if (typeof document !== 'undefined') {
  jest.requireActual<typeof import('@testing-library/dom')>('@testing-library/dom').configure({ asyncUtilTimeout: 30_000 });
}

deriveEachKeyOnce();
beforeAll(writesDoNotWaitForTheDisk);

// Jest compares bytes one by one, as if each were a property: seconds for a few megabytes. Unequal bytes still get its full answer.
jestExpect.addEqualityTesters([(a, b) => (Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b) ? true : undefined)]);

// A shared workspace writer registration retires on an idle timer (#1404). Keep
// one registration per write in ordinary suites, so a deferred release never
// lands inside a later test that observes the filesystem. The writer lease
// suite opts back in explicitly.
process.env.FLUJO_WRITER_LEASE_IDLE_MS = '0';

// Tests never use this computer's real key store (Windows data protection,
// macOS Keychain, Linux keyring). Suites that test the system key install a
// fake store with setSystemKeyStoreForTests.
process.env.FLUJO_SYSTEM_KEY_STORE = 'off';

// Workspace route wrappers now await the real layout barrier. Give every Jest
// environment an isolated installation root before test modules are evaluated,
// so an unmocked route can never migrate or write the checkout's real data.
// The dedicated endurance environment validates a runner-owned root. Its three
// OS processes must share persistence, including after an unclean termination.
// An inherited environment variable alone never opts ordinary tests into it.
const enduranceDataRoot = (globalThis as typeof globalThis & {
  __personaGoalEnduranceDataRoot?: string;
}).__personaGoalEnduranceDataRoot;
const jestDataRoot = enduranceDataRoot
  ?? fs.mkdtempSync(path.join(os.tmpdir(), `flujo-jest-data-${process.pid}-`));
// An MCP-launched command may carry the installation parent separately from its
// workspace-scoped FLUJO_DATA_DIR. Jest owns a wholly independent root, so drop
// that inherited boundary marker before test modules resolve application paths.
delete process.env.FLUJO_PARENT_DATA_DIR;
process.env.FLUJO_DATA_DIR = jestDataRoot;
process.env.FLUJO_RUNTIME_ENV_DIR = jestDataRoot;
fs.mkdirSync(path.join(jestDataRoot, 'workspaces', 'default-workspace'), { recursive: true });

// Next's instrumentation hook is not executed by direct route-unit imports.
// Model normal completed startup for ordinary tests; migration suites call
// _resetWorkspaceMigrationState() in their own beforeEach and therefore still
// exercise the actual transaction and every failure/recovery checkpoint.
beforeEach(async () => {
  const ready = Promise.resolve();
  setWorkspaceLayoutPreparation(ready);
  await ready;
});

afterAll(async () => {
  // Some suites temporarily replace (or delete) FLUJO_DATA_DIR in afterEach.
  // Reassert the sandbox before any global teardown work can enqueue or resolve
  // another path.
  delete process.env.FLUJO_PARENT_DATA_DIR;
  process.env.FLUJO_DATA_DIR = jestDataRoot;

  // Statistics writes are intentionally fire-and-forget in production. Keep
  // this environment's isolated data root selected until every queued append
  // has settled; otherwise a late append resolves FLUJO_DATA_DIR after it has
  // been restored and leaks test telemetry into the inherited workspace.
  const { flushStatisticsEvents } = jest.requireActual<
    typeof import('@/backend/services/statistics')
  >('@/backend/services/statistics');
  await flushStatisticsEvents();

  setWorkspaceLayoutPreparation(undefined);
  await letGoOfEarlierFiles();
  // A process a test left behind can hold this folder for a moment. It lives in
  // the run's private temp root, which the global teardown removes again.
  if (!enduranceDataRoot) {
    try { fs.rmSync(jestDataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    catch (error) { console.warn(`[jest] Kept ${jestDataRoot} for the run cleanup: ${(error as Error).message}`); }
  }
  // Deliberately do not restore an inherited FLUJO_DATA_DIR. Jest's next test
  // environment replaces it with another isolated root, and the worker exits
  // after its final environment. Keeping this temp path selected also confines
  // callbacks that outlive the suite instead of letting them reach real data.
  delete process.env.FLUJO_PARENT_DATA_DIR;
  process.env.FLUJO_DATA_DIR = jestDataRoot;
});

// Load the log after each test module has installed its mocks. Importing it at
// setup evaluation time also loaded persistConversationState too early, binding
// that module to the real storage backend instead of focused test fixtures.
beforeAll(() => {
  const { _setConversationLogDirForTests } = jest.requireActual<
    typeof import('@/backend/execution/flow/conversationLog')
  >('@/backend/execution/flow/conversationLog');
  _setConversationLogDirForTests(enduranceDataRoot
    ? path.join(enduranceDataRoot, 'conversation-logs')
    : path.join(os.tmpdir(), `flujo-test-convlogs-${process.pid}`));
});
