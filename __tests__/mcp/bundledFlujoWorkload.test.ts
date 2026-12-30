import { computeBundledFlujoWorkloadDefinitions, computeBundledFlujoWorkloadInventory } from '@/backend/services/mcp/bundledFlujoWorkloadInventory';
import { FLUJO_AUTHORING_TOOLS, FLUJO_FLOW_TOOLS, FLUJO_SERVER_TOOLS, FLUJO_AUTOMATION_TOOLS, FLUJO_STATE_TOOLS } from '@/backend/services/mcp/flujoControlApi';
import { assertVerifiedBundledFlujoWorkloadStart } from '@/backend/services/mcp/trustedHost';
import { resolveBundledFlujoWorkloadRequest, withBundledFlujoWorkloadAuthorization, type BundledFlujoWorkloadAuthorization, type PendingBundledFlujoWorkload } from '@/backend/services/security/bundledFlujoWorkload';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getCurrentWorkspace } from '@/utils/workspace';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { attachTrustedHost, getManagedTrustedHost } from '@/backend/services/mcp/trustedHost';
import { prepareBundledFlujoWorkload, getPendingWorkloadEnvironment } from '@/backend/services/security/bundledFlujoWorkload';
import { APPROVED_BUNDLED_FLUJO_SETUP_MS, installApprovedBundledFlujo, type ApprovedBundledFlujo } from './fixtures/approvedBundledFlujo';
import { assertMcpRuntimeAuthorityRetired, createStdioTransport, McpRuntimeAuthorityRetirementError, retireMcpRuntimeAuthority,
  settleMcpRuntimeAuthorityRetirement } from '@/backend/services/mcp/connection';
import { AsyncLocalStorage } from 'node:async_hooks';
import { forgetReadExecutables } from './fixtures/trustedHostFingerprint';
import { trustedHostMcpPolicySchema, verifyTrustedHostMcp } from '@/backend/services/security/trustedHostMcp';
import { previewBundledHostConsent } from '@/backend/services/security/bundledMcpConsent';

type FsCallback = (error: NodeJS.ErrnoException | null, ...values: unknown[]) => void;
/**
 * Runs the real callback-style call through `observe`, which sees the actual
 * outcome and may answer with a fault instead. The production code keeps raw
 * descriptor numbers, so faults land on the exact descriptor it acted on.
 */
function intercept(actual: (...args: never[]) => unknown, observe: (args: unknown[], error: NodeJS.ErrnoException | null, values: unknown[], done: FsCallback) => void) {
  return (...args: unknown[]) => {
    const done = args.pop() as FsCallback;
    Reflect.apply(actual, fs, [...args, (error: NodeJS.ErrnoException | null, ...values: unknown[]) => observe(args, error, values, done)]);
  };
}
const answer = (error: NodeJS.ErrnoException | null, values: unknown[], done: FsCallback) => done(error, ...values);
const realFs = { open: fs.open, fstat: fs.fstat, close: fs.close };
const ioFault = (message: string) => Object.assign(new Error(message), { code: 'EIO' });

function reportRetirementSites(error: unknown, seen = new Set<unknown>()) {
  if (!(error instanceof Error) || seen.has(error)) return;
  seen.add(error);
  try {
    const sites = error.stack?.match(/bundledFlujoWorkload\.ts:\d+:\d+/g) ?? [];
    console.info('[workload-recovery-site]', sites);
  } catch { /* Preserve the actual fixture failure. */ }
  if (error instanceof AggregateError) for (const nested of error.errors) reportRetirementSites(nested, seen);
  reportRetirementSites(error.cause, seen);
}

test.each(['FLUJO_MCP_WORKLOAD_TOKEN', 'flujo_mcp_workload_token', 'Flujo_Mcp_Workload_Token',
  'FLUJO_MCP_WORKLOAD_AUDIENCE', 'flujo_mcp_workload_audience', 'Flujo_Mcp_Workload_Audience'])
('reserved persisted %s denies unrelated and worker stdio before eligibility returns', name => {
  const previous = process.env.FLUJO_WORKER_MODE;
  try {
    const descriptor = SHIPPED_MCP_SERVERS.find(item => item.packageDirectory === 'filesystem')!;
    for (const worker of [undefined, '1']) {
      if (worker === undefined) delete process.env.FLUJO_WORKER_MODE; else process.env.FLUJO_WORKER_MODE = worker;
      const config = createShippedServerConfig(descriptor);
      expect(prepareBundledFlujoWorkload(config)).toBeUndefined();
      for (const trustedHost of [undefined, { schemaVersion: 1, kind: 'trusted-host', privileges: 'owner-account',
        runtime: 'node', entryPoint: process.execPath, sourceRoot: path.dirname(process.execPath),
        sourceDigest: '0'.repeat(64), executableDigest: '0'.repeat(64), environmentNames: [] }]) {
        expect(() => prepareBundledFlujoWorkload({ ...config, trustedHost, env: { ...config.env, [name]: 'persisted-untrusted-value' } })).toThrow();
      }
    }
  } finally {
    if (previous === undefined) delete process.env.FLUJO_WORKER_MODE; else process.env.FLUJO_WORKER_MODE = previous;
  }
});

test.each([false, true])('review inventory commits every available mapped tool and six protocols (screenshot enabled: %s)', async enabled => {
  const previous = process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED;
  process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED = enabled ? '1' : '0';
  try {
  const mapped = [...FLUJO_AUTHORING_TOOLS, ...FLUJO_FLOW_TOOLS, ...FLUJO_SERVER_TOOLS, ...FLUJO_AUTOMATION_TOOLS, ...FLUJO_STATE_TOOLS];
  expect(mapped).toHaveLength(48);
  const definitions = await computeBundledFlujoWorkloadDefinitions();
  expect(definitions.filter(item => item.tool).map(item => item.action.action).sort()).toEqual(mapped.filter(name => enabled || name !== 'system_screenshot').sort());
  expect(definitions.filter(item => !item.tool).map(item => item.action.action).sort()).toEqual(
    ['listTools', 'listResources', 'listResourceTemplates', 'readResource', 'listSkills', 'getSkill'].sort());
  expect(await computeBundledFlujoWorkloadInventory()).toHaveLength(enabled ? 54 : 53);
  for (const item of definitions) {
    expect(item.schema).toEqual(expect.objectContaining({ type: 'object' }));
    expect(item.action.schemaDigest).toMatch(/^[a-f0-9]{64}$/);
  }
  } finally { if (previous === undefined) delete process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED; else process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED = previous; }
});

test('public lookalikes cannot issue a private start proof or enter workload ALS', async () => {
  expect(() => assertVerifiedBundledFlujoWorkloadStart({}, {} as PendingBundledFlujoWorkload)).toThrow();
  const request = new Request('http://127.0.0.1:4200/api/mcp/flujo/tools');
  const forged = { workspace: 'default', serverName: 'flujo', generation: 'synthetic', inventory: [],
    readRequest: () => request, recheck: async () => null } satisfies BundledFlujoWorkloadAuthorization;
  const effect = jest.fn(async () => 'executed');
  await expect(withBundledFlujoWorkloadAuthorization(forged, request, effect)).rejects.toThrow();
  expect(effect).not.toHaveBeenCalled();
});

test.each(['Bearer flo_mcp1_bad', 'bearer FLO_MCP1_bad', 'Basic flo_mcp1_bad', 'Bearer flo_mcp1_bad, Bearer owner'])
('present malformed workload credential categorically denies rather than owner fallback: %s', async authorization => {
  const result = await resolveBundledFlujoWorkloadRequest(new Request('http://127.0.0.1:4200/api/mcp/flujo/tools', {
    headers: { authorization },
  }));
  expect(result.kind).toBe('denied');
  if (result.kind === 'denied') expect(result.response.status).toBe(401);
});

test('unrelated owner credential remains outside workload authority', async () => {
  expect(await resolveBundledFlujoWorkloadRequest(new Request('http://127.0.0.1:4200/api/mcp/flujo/tools', {
    headers: { authorization: 'Bearer synthetic-owner-credential' },
  }))).toEqual({ kind: 'unrelated' });
});

test.each(['object', 'unrelated-request'])('present public %s carrier never falls back to ordinary effect authority', async kind => {
  const carrier = Object.getOwnPropertyDescriptor(globalThis, Symbol.for('FLUJO:bundled-flujo-workload-request:v1'))!.value as AsyncLocalStorage<unknown>;
  const frame = kind === 'object' ? { url: 'http://127.0.0.1:4200/api/mcp/flujo/tools', authorization: 'lookalike' }
    : new Request('http://127.0.0.1:4200/api/mcp/flujo/tools', { headers: { authorization: 'Bearer unrelated-owner' } });
  await carrier.run(frame, async () => {
    const workloadModule = jest.requireActual<typeof import('@/backend/services/security/bundledFlujoWorkload')>('@/backend/services/security/bundledFlujoWorkload');
    expect(() => workloadModule.getAuthorizedBundledFlujoWorkloadToolNames()).toThrow();
    await expect(workloadModule.assertBundledFlujoWorkloadEffectCurrent()).rejects.toThrow();
    await expect(workloadModule.assertBundledFlujoWorkloadAction('listTools', 'GET', '/api/mcp/flujo/tools')).rejects.toThrow();
  });
});

// Every private read on Windows starts two fresh native permission checks, and
// one contract case makes dozens of them: 40 s on an idle PC and up to a minute
// beside another worker on a busy one. The limit leaves room for more.
const WORKLOAD_CASE_MS = 240_000;
// Cancel early enough that retirement and fixture cleanup still finish in time.
const WORKLOAD_CLEANUP_MS = 20_000;

describe('real private consent and fresh guarded workload contract', () => {
let consent!: ApprovedBundledFlujo;
beforeAll(async () => {
  const startedAt = performance.now();
  consent = await installApprovedBundledFlujo({
    prefix: 'flujo-workload-control-',
    env: { FLUJO_SYSTEM_SCREENSHOT_ENABLED: '0', FLUJO_MCP_WORKLOAD_TRACE: '1' },
    timed: async (name, operation) => {
      console.info('[workload-control]', `${name}:start`, Math.round(performance.now() - startedAt));
      try { return await operation(); } finally { console.info('[workload-control]', `${name}:settled`, Math.round(performance.now() - startedAt)); }
    },
  });
}, APPROVED_BUNDLED_FLUJO_SETUP_MS);
afterAll(async () => { await consent?.remove(); });

test('after a move to another port the old approval stays refused and a new review offers the current address', async () => {
  const previous = process.env.FLUJO_BASE_URL;
  process.env.FLUJO_BASE_URL = 'http://127.0.0.1:4300';
  try {
    expect(consent.approved.env.FLUJO_BASE_URL).toBe('http://127.0.0.1:4200');
    expect(() => prepareBundledFlujoWorkload(consent.approved)).toThrow();
    const renewed = await previewBundledHostConsent(consent.approved.name, { runtimeHome: 'host' });
    expect(renewed.config.env.FLUJO_BASE_URL).toBe('http://127.0.0.1:4300');
    expect(prepareBundledFlujoWorkload(renewed.config)).toBeDefined();
  } finally {
    if (previous === undefined) delete process.env.FLUJO_BASE_URL; else process.env.FLUJO_BASE_URL = previous;
  }
}, WORKLOAD_CASE_MS);

test.each(['lifecycle', 'transient-private-reads', 'crossgraph-positive','inventory-drift', 'deferred-owner-drift', 'retired-selected-context',
  'retire-unlink-retry', 'retire-closed-descriptor-retry', 'retire-unknown-parent', 'retire-quarantine-retry', 'retire-acquisition-ambiguous', 'verification-threeway-drain',
  'diagnostic-explicit', 'diagnostic-close', 'diagnostic-onclose', 'diagnostic-start-failed'] as const)
('%s', async mode => {
  const startedAt = performance.now();
  const stamp = (name: string) => console.info('[workload-control]', name, Math.round(performance.now() - startedAt));
  const timed = async <T,>(name: string, operation: () => Promise<T>): Promise<T> => {
    stamp(`${name}:start`);
    try { return await operation(); } finally { stamp(`${name}:settled`); }
  };
  const cancellation = new AbortController();
  const deadline = setTimeout(() => {
    cancellation.abort(new Error('Workload fixture cancellation deadline.'));
    try { stamp('deadline-abort'); } catch { /* Keep cancellation independent of diagnostic logging. */ }
  }, WORKLOAD_CASE_MS - WORKLOAD_CLEANUP_MS);
  let graphB!: typeof import('@/backend/services/security/bundledFlujoWorkload');
  let readerDelegate!: { current: typeof import('@/backend/services/security/trustedHostMcp').readPrivateApprovalSetAsync };
  if (mode === 'deferred-owner-drift') jest.doMock('@/backend/services/security/trustedHostMcp', () => {
    const actual = jest.requireActual<typeof import('@/backend/services/security/trustedHostMcp')>('@/backend/services/security/trustedHostMcp');
    readerDelegate = { current: actual.readPrivateApprovalSetAsync };
    return { ...actual, readPrivateApprovalSetAsync: (...args: Parameters<typeof actual.readPrivateApprovalSetAsync>) => readerDelegate.current(...args) };
  });
  try {
    jest.isolateModules(() => { graphB = jest.requireActual('@/backend/services/security/bundledFlujoWorkload'); });
  } finally {
    if (mode === 'deferred-owner-drift') jest.dontMock('@/backend/services/security/trustedHostMcp');
  }
  expect(graphB.assertBundledFlujoWorkloadEffectCurrent).not.toBe(jest.requireActual('@/backend/services/security/bundledFlujoWorkload').assertBundledFlujoWorkloadEffectCurrent);
  const serviceKey = Symbol('Source control global graph B service');
  const capturedService = Object.freeze({ assertEffect: graphB.assertBundledFlujoWorkloadEffectCurrent });
  Object.defineProperty(globalThis, serviceKey, { value: capturedService, configurable: true });
  const { application, proposed } = consent;
  const approved = { config: consent.approved };
  // Files a case creates for itself; the shared consent stays untouched.
  const scratch = fs.mkdtempSync(path.join(consent.fixture, 'case-'));
  let transport: { start(): Promise<void>; close(): Promise<void> } | undefined;
  let primaryFailed = false;
  let primaryError: unknown;
  const foreignDescriptors: number[] = [];
  let retireQuarantinedAuthority: (() => Promise<void>) | undefined;
  let preservedUnknown: string | undefined;
  try {
    if (mode === 'verification-threeway-drain') {
      const actualOpen = fs.promises.open.bind(fs.promises);
      const sourceFile = trustedHostMcpPolicySchema.parse(approved.config.trustedHost).entryPoint;
      const dependencyFile = path.join(application, 'node_modules', 'fixture-dependency', 'index.js');
      let sourceEntered!: () => void, dependencyEntered!: () => void, executableFinished!: () => void;
      let releaseSource!: () => void, releaseDependency!: () => void;
      const sourceGate = new Promise<void>(resolve => { sourceEntered = resolve; });
      const dependencyGate = new Promise<void>(resolve => { dependencyEntered = resolve; });
      const executableGate = new Promise<void>(resolve => { executableFinished = resolve; });
      const sourceFinish = new Promise<void>(resolve => { releaseSource = resolve; });
      const dependencyFinish = new Promise<void>(resolve => { releaseDependency = resolve; });
      let sourceClosed = false, dependencyClosed = false, executableClosed = false, settled = false;
      const spy = jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
        const handle = await actualOpen(...args), filename = String(args[0]);
        const read = handle.read.bind(handle), close = handle.close.bind(handle);
        if (filename === approved.config.command) {
          handle.read = (async () => { throw new Error('Actual executable read refused.'); }) as typeof handle.read;
          handle.close = async () => { await close(); executableClosed = true; executableFinished(); };
        } else if (filename === sourceFile || filename === dependencyFile) {
          handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
            if (filename === sourceFile) { sourceEntered(); await sourceFinish; }
            else { dependencyEntered(); await dependencyFinish; }
            return read(...readArgs);
          }) as typeof handle.read;
          handle.close = async () => { await close(); if (filename === sourceFile) sourceClosed = true; else dependencyClosed = true; };
        }
        return handle;
      });
      // A check reads unchanged files only once; this makes it read all three for real.
      const touched = new Date();
      for (const file of [sourceFile, dependencyFile]) fs.utimesSync(file, touched, touched);
      forgetReadExecutables();
      const verification = verifyTrustedHostMcp(approved.config, cancellation.signal);
      const outcome = verification.then(() => { settled = true; return undefined; }, error => { settled = true; return error; });
      let abort!: () => void;
      const aborted = new Promise<never>((_, reject) => {
        abort = () => reject(new Error('Threeway fixture cancelled before held readers entered.'));
        cancellation.signal.addEventListener('abort', abort, { once: true });
      });
      try {
        await Promise.race([Promise.all([sourceGate, dependencyGate, executableGate]), aborted,
          outcome.then(() => { throw new Error('Verification settled before all genuine reader gates.'); })]);
        await new Promise<void>(resolve => { setImmediate(resolve); });
        expect(executableClosed).toBe(true); expect(settled).toBe(false);
        releaseSource();
        await new Promise<void>(resolve => { setImmediate(resolve); });
        expect(settled).toBe(false); expect(dependencyClosed).toBe(false);
        releaseDependency();
        expect((await outcome).message).toContain('package revision changed');
        expect(sourceClosed).toBe(true); expect(dependencyClosed).toBe(true); expect(executableClosed).toBe(true);
      } finally {
        releaseSource(); releaseDependency();
        await outcome;
        cancellation.signal.removeEventListener('abort', abort); spy.mockRestore();
      }
      return;
    }
    const capsule = prepareBundledFlujoWorkload(approved.config)!;
    const environment = getPendingWorkloadEnvironment(approved.config, capsule);
    const token = environment.FLUJO_MCP_WORKLOAD_TOKEN;
    const request = () => new Request('http://127.0.0.1:4200/api/mcp/flujo/tools', { signal: cancellation.signal, headers: {
      host: '127.0.0.1:4200', 'x-flujo-workspace': getCurrentWorkspace(), authorization: `Bearer ${token}`,
    } });
    expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
    if (mode.startsWith('diagnostic-')) {
      const reason = mode.slice('diagnostic-'.length);
      const original = new Error('Controlled original lifecycle failure.');
      const cleanup = new Error('Controlled original cleanup failure.');
      const nativeStart = jest.fn(async () => { if (reason === 'start-failed') throw original; });
      const nativeClose = jest.fn(async () => { if (reason === 'close' || reason === 'start-failed') throw cleanup; });
      const callback = jest.fn(() => { throw original; });
      const controlled = { start: nativeStart, close: nativeClose, onclose: reason === 'onclose' ? callback : undefined };
      transport = controlled;
      await attachTrustedHost(controlled, approved.config, reason === 'explicit' ? callback : undefined, capsule);
      if (reason !== 'start-failed') await timed('diagnostic-guarded-start', () => controlled.start());
      const actualInfo = console.info;
      const observations: unknown[][] = [];
      const sink = jest.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
        if (args[0] === '[trusted-host-retirement]') {
          observations.push(args); throw new Error('Controlled diagnostic sink failure.');
        }
        Reflect.apply(actualInfo, console, args);
      });
      try {
        const operation = () => reason === 'explicit' ? getManagedTrustedHost(controlled)!.retire()
          : reason === 'onclose' ? controlled.onclose!() : reason === 'close' ? controlled.close() : controlled.start();
        let failure: unknown;
        try { await operation(); } catch (error) { failure = error; }
        expect(failure).toBeInstanceOf(AggregateError);
        const errors = (failure as AggregateError).errors;
        expect(errors).toEqual(reason === 'start-failed' ? [original, cleanup] : [reason === 'close' ? cleanup : original]);
        // A server that closed by itself retires in the background; the same
        // retirement is joined here before the durable outcome is checked.
        if (reason === 'onclose') await getManagedTrustedHost(controlled)!.retire();
        expect(observations).toHaveLength(1);
        expect(observations[0].slice(0, 3)).toEqual(['[trusted-host-retirement]', reason, reason === 'start-failed' ? 'transport-start' : 'ready']);
        expect(Number.isSafeInteger(observations[0][3])).toBe(true);
        expect(observations[0][3]).toBeGreaterThanOrEqual(0);
        expect(() => getPendingWorkloadEnvironment(approved.config, capsule)).toThrow();
        await expect(getManagedTrustedHost(controlled)!.assertCurrent(approved.config)).rejects.toThrow();
        expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
        expect(nativeClose).toHaveBeenCalledTimes(reason === 'close' || reason === 'start-failed' ? 1 : 0);
        expect(callback).toHaveBeenCalledTimes(reason === 'explicit' || reason === 'onclose' ? 1 : 0);
      } finally { sink.mockRestore(); }
      // The controlled native close owns no process or FD; its deliberate error
      // was asserted above. Genuine capsule retirement has completed.
      transport = undefined;
      return;
    }
    const start = jest.fn(async () => undefined), close = jest.fn(async () => undefined);
    transport = { start, close };
    await attachTrustedHost(transport, approved.config, undefined, capsule);
    const key = createHash('sha256').update(token).digest('hex');
    let recordDescriptor: number | undefined;
    const opened = mode.startsWith('retire-') ? jest.spyOn(fs, 'open').mockImplementation(intercept(realFs.open, (args, error, values, done) => {
      if (!error && String(args[0]).endsWith(`${key}.pending`) && typeof args[1] === 'number' && (args[1] & fs.constants.O_EXCL)) recordDescriptor = values[0] as number;
      answer(error, values, done);
    })) : undefined;
    try { await timed('guarded-start', () => transport!.start()); } finally { opened?.mockRestore(); }
    expect(start).toHaveBeenCalledTimes(1);
    expect((await timed('resolve-active', () => resolveBundledFlujoWorkloadRequest(request()))).kind).toBe('authorized');
    const admittedRequest = request();
    const admitted = await resolveBundledFlujoWorkloadRequest(admittedRequest);
    if (admitted.kind !== 'authorized') throw new Error('Genuine request not admitted.');
    const producer = jest.fn();
    if (mode === 'crossgraph-positive') {
    await withBundledFlujoWorkloadAuthorization(admitted.authorization, admittedRequest, async () => {
      expect(() => graphB.getAuthorizedBundledFlujoWorkloadToolNames()).toThrow(graphB.BundledFlujoWorkloadError);
      const service = Reflect.get(globalThis, serviceKey) as typeof capturedService;
      await timed('graph-b-effect', () => service.assertEffect());
      await timed('graph-b-action', () => graphB.assertBundledFlujoWorkloadAction('listTools', 'GET', '/api/mcp/flujo/tools'));
      producer();
    });
    expect(producer).toHaveBeenCalledTimes(1);
    }
    if (mode === 'inventory-drift') {
    await withBundledFlujoWorkloadAuthorization(admitted.authorization, admittedRequest, async () => {
      await timed('graph-b-prime', () => capturedService.assertEffect());
      process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED = '1';
      try { await expect(capturedService.assertEffect()).rejects.toThrow(); }
      finally { process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED = '0'; }
    });
    expect(producer).not.toHaveBeenCalled();
    }
    const ownerFilename = process.env.FLUJO_OWNER_AUTH_FILE!;
    const originalOwner = fs.readFileSync(ownerFilename);
    const changed = JSON.parse(originalOwner.toString()); changed.credentials = [];
    if (mode === 'lifecycle') {
      const { bundledFlujoWorkloadJsonResponse, bindBundledFlujoWorkloadStream, assertBundledFlujoWorkloadAction } =
        jest.requireActual<typeof import('@/backend/services/security/bundledFlujoWorkload')>('@/backend/services/security/bundledFlujoWorkload');
      const resourceRequest = new Request('http://127.0.0.1:4200/api/mcp/flujo/resources', {
        signal: cancellation.signal, headers: { host: '127.0.0.1:4200', 'x-flujo-workspace': getCurrentWorkspace(), authorization: `Bearer ${token}` },
      });
      const resourceAuthorization = await resolveBundledFlujoWorkloadRequest(resourceRequest);
      if (resourceAuthorization.kind !== 'authorized') throw new Error('Genuine resource request not admitted.');
      await withBundledFlujoWorkloadAuthorization(resourceAuthorization.authorization, resourceRequest, async () => {
        await expect(assertBundledFlujoWorkloadAction(['listResources', 'listResourceTemplates'], 'GET', '/api/mcp/flujo/resources')).resolves.toBeUndefined();
        await expect(assertBundledFlujoWorkloadAction(['listResources', 'unapproved-action'], 'GET', '/api/mcp/flujo/resources')).rejects.toThrow();
      });
      const fixed = { tools: ['fixture-tool'] };
      const accepted = bindBundledFlujoWorkloadStream(bundledFlujoWorkloadJsonResponse(fixed), admitted.authorization, admittedRequest.signal);
      await expect(accepted.json()).resolves.toEqual(fixed);
      // Serialization alone grants no publication authority: revoke the real
      // private owner before the bound fixed body can publish its first byte.
      const refused = bindBundledFlujoWorkloadStream(bundledFlujoWorkloadJsonResponse(fixed), admitted.authorization, admittedRequest.signal);
      fs.writeFileSync(ownerFilename, JSON.stringify(changed));
      try {
        await expect(refused.text()).rejects.toThrow();
        expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
      } finally { fs.writeFileSync(ownerFilename, originalOwner); }
    }
    if (mode === 'transient-private-reads') {
      // Issue #1050: every private read of the ledger in the resource-list guard
      // (initial set, both approval pairs, final set) and every read of the
      // server config meets one short-lived lock and must recover instead of
      // refusing the request. A storage write also replaces the config between
      // the guard's first two looks at it.
      const ledgerFile = path.resolve(process.env.FLUJO_MCP_TRUSTED_HOST_FILE!);
      const isConfig = (file: string) => file.endsWith(`${path.sep}db${path.sep}mcp_servers.json`);
      const actualOpen = fs.promises.open.bind(fs.promises);
      let ledgerOpens = 0, injected = 0, configOpens = 0, configInjected = 0, configReplaced = false;
      const busy = jest.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof fs.promises.open>) => {
        const file = path.resolve(String(args[0]));
        if (file === ledgerFile && ledgerOpens++ % 2 === 0) {
          injected += 1; throw Object.assign(new Error('Injected short-lived lock.'), { code: 'EBUSY', errno: -4082 });
        }
        if (isConfig(file) && !configReplaced) {
          configReplaced = true;
          fs.copyFileSync(file, `${file}.replacement`);
          fs.renameSync(`${file}.replacement`, file);
        } else if (isConfig(file) && configOpens++ % 2 === 0) {
          configInjected += 1; throw Object.assign(new Error('Injected short-lived lock.'), { code: 'EBUSY', errno: -4082 });
        }
        return actualOpen(...args);
      });
      const resourceRequest = new Request('http://127.0.0.1:4200/api/mcp/flujo/resources', {
        signal: cancellation.signal, headers: { host: '127.0.0.1:4200', 'x-flujo-workspace': getCurrentWorkspace(), authorization: `Bearer ${token}` },
      });
      try {
        expect((await timed('resolve-transient', () => resolveBundledFlujoWorkloadRequest(resourceRequest))).kind).toBe('authorized');
      } finally { busy.mockRestore(); }
      expect(injected).toBeGreaterThanOrEqual(4);
      expect(configReplaced).toBe(true);
      expect(configInjected).toBeGreaterThanOrEqual(3);
    }
    if (mode === 'deferred-owner-drift') {
    await withBundledFlujoWorkloadAuthorization(admitted.authorization, admittedRequest, async () => {
      await timed('graph-b-prime', () => capturedService.assertEffect());
      const actualRead = readerDelegate.current;
      let enter!: () => void, release!: () => void, paused = false;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      const continuation = new Promise<void>(resolve => { release = resolve; });
      readerDelegate.current = async (filenames, signal) => {
        const value = await actualRead(filenames, signal);
        if (filenames.includes(ownerFilename) && !paused) { paused = true; stamp('owner-read:entered'); enter(); await continuation; }
        return value;
      };
      const checking = timed('graph-b-drift', () => capturedService.assertEffect());
      try {
        // Observe early completion/refusal as well as the gate; always release
        // and drain the real guard in finally before restoring its reader.
        await Promise.race([entered, checking.then(() => { throw new Error('Workload guard completed before owner-read gate.'); })]);
        fs.writeFileSync(ownerFilename, JSON.stringify(changed));
        release();
        await expect(checking).rejects.toBeInstanceOf(jest.requireActual('@/backend/services/security/bundledFlujoWorkload').BundledFlujoWorkloadError);
        expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
        await expect(capturedService.assertEffect()).rejects.toBeInstanceOf(jest.requireActual('@/backend/services/security/bundledFlujoWorkload').BundledFlujoWorkloadError);
        await expect(graphB.assertBundledFlujoWorkloadAction('listTools', 'GET', '/api/mcp/flujo/tools')).rejects.toThrow();
        expect(() => graphB.getAuthorizedBundledFlujoWorkloadToolNames()).toThrow();
      } finally {
        release();
        try { await checking; } catch { /* The refusal is asserted above; drain before fixture restoration. */ }
        readerDelegate.current = actualRead; fs.writeFileSync(ownerFilename, originalOwner);
      }
    });
    expect(producer).not.toHaveBeenCalled();
    }
    const ledger = process.env.FLUJO_MCP_TRUSTED_HOST_FILE!;
    const namespace = createHash('sha256').update(path.resolve(ledger)).digest('hex').slice(0, 24);
    const workloadDirectory = path.join(path.dirname(ledger), `.flujo-workloads-${namespace}`);
    let expectedCloseCount = 1;
    if (mode === 'retire-quarantine-retry') {
      const retireOwned = () => retireMcpRuntimeAuthority(proposed.name, getCurrentWorkspace(), capsule, undefined);
      retireQuarantinedAuthority = retireOwned;
      const actualUnlink = fs.promises.unlink.bind(fs.promises);
      let injected = 0;
      const fault = jest.spyOn(fs.promises, 'unlink').mockImplementation(async filename => {
        if (path.resolve(String(filename)) === path.join(workloadDirectory, `${key}.json`)) {
          injected += 1; throw ioFault('Owned quarantine unlink fault.');
        }
        return actualUnlink(filename);
      });
      try {
        await expect(retireOwned()).rejects.toThrow(McpRuntimeAuthorityRetirementError);
        expect(injected).toBe(1);
        expect(() => assertMcpRuntimeAuthorityRetired(proposed.name)).toThrow(McpRuntimeAuthorityRetirementError);
        // A launch first retries the failed retirement; the fault is still there.
        await expect(createStdioTransport(approved.config)).rejects.toThrow(McpRuntimeAuthorityRetirementError);
        expect(injected).toBe(2);
        const unrelated = prepareBundledFlujoWorkload(approved.config);
        if (!unrelated) throw new Error('Genuine unrelated pending authority unavailable.');
        await retireMcpRuntimeAuthority(proposed.name, getCurrentWorkspace(), unrelated, undefined);
        expect(() => assertMcpRuntimeAuthorityRetired(proposed.name)).toThrow(McpRuntimeAuthorityRetirementError);
      } finally { fault.mockRestore(); }
      // Once the cause is gone, the step every launch runs first heals the quarantine by itself.
      await settleMcpRuntimeAuthorityRetirement(proposed.name);
      expect(injected).toBe(2);
      expect(() => assertMcpRuntimeAuthorityRetired(proposed.name)).not.toThrow();
      expect(() => getPendingWorkloadEnvironment(approved.config, capsule)).toThrow();
      expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
    }
    let unknownSiblingCreated = false;
    if (mode === 'retire-acquisition-ambiguous') {
      const actualOpen = fs.openSync, actualStat = fs.fstatSync, actualClose = fs.closeSync;
      const actualUnlink = fs.promises.unlink.bind(fs.promises);
      const recordName = path.join(workloadDirectory, `${key}.json`);
      let acquired: number | undefined, failedStat = false;
      // Private file checks read through file handles, so the first read-only
      // descriptor this close opens on the record is its close witness.
      const opened = jest.spyOn(fs, 'open').mockImplementation(intercept(realFs.open, (openArgs, error, values, done) => {
        if (!error && String(openArgs[0]) === recordName && typeof openArgs[1] === 'number' && (openArgs[1] & fs.constants.O_RDWR) === 0
            && (openArgs[1] & fs.constants.O_WRONLY) === 0 && acquired === undefined) acquired = values[0] as number;
        answer(error, values, done);
      }));
      const stat = jest.spyOn(fs, 'fstat').mockImplementation((...args: unknown[]) => {
        if (args[0] === acquired && !failedStat) { failedStat = true; (args.at(-1) as FsCallback)(ioFault('Owned acquisition validation fault.')); return; }
        intercept(realFs.fstat, (_args, error, values, done) => answer(error, values, done))(...args);
      });
      const closed = jest.spyOn(fs, 'close').mockImplementation((...args: unknown[]) => {
        if (args[0] === acquired) { (args.at(-1) as FsCallback)(ioFault('Ambiguous acquired descriptor close.')); return; }
        intercept(realFs.close, (_args, error, values, done) => answer(error, values, done))(...args);
      });
      const unlink = jest.spyOn(fs.promises, 'unlink').mockImplementation(async filename => {
        if (String(filename) === recordName) throw ioFault('Owned unlink fault.');
        return actualUnlink(filename);
      });
      try { await expect(transport.close()).rejects.toThrow(); }
      finally { opened.mockRestore(); stat.mockRestore(); closed.mockRestore(); unlink.mockRestore(); }
      expect(failedStat).toBe(true); expect(acquired).toBeDefined();
      foreignDescriptors.push(acquired!);
      expect(actualStat(acquired!).isFile()).toBe(true);
      const retryOpen = jest.spyOn(fs, 'open');
      let retryRecordOpens = 0;
      try { await expect(transport.close()).rejects.toThrow(); retryRecordOpens = retryOpen.mock.calls.filter(args => String(args[0]) === recordName).length; }
      finally { retryOpen.mockRestore(); }
      expect(retryRecordOpens).toBe(0);
      expect(actualStat(acquired!).isFile()).toBe(true);
      expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
      // The fixture owns this genuinely acquired handle. Closing it establishes
      // authoritative EBADF; no production clear or authority mock is involved.
      actualClose(acquired!); foreignDescriptors.pop();
      const unrelated = path.join(scratch, 'ambiguous-acquisition-foreign.json');
      fs.writeFileSync(unrelated, '{"unrelated":"preserve"}');
      for (let count = 0; count < 64; count++) {
        const fd = actualOpen(unrelated, 'r'); foreignDescriptors.push(fd);
        if (fd === acquired) break;
      }
      expect(foreignDescriptors).toContain(acquired);
      await expect(transport.close()).rejects.toThrow();
      for (const fd of foreignDescriptors) expect(actualStat(fd).isFile()).toBe(true);
      expect(fs.readFileSync(unrelated, 'utf8')).toBe('{"unrelated":"preserve"}');
      for (const fd of foreignDescriptors) actualClose(fd);
      foreignDescriptors.length = 0;
      expectedCloseCount = 4;
    }
    if (mode === 'retire-unlink-retry' || mode === 'retire-unknown-parent') {
      const actualUnlink = fs.promises.unlink.bind(fs.promises);
      let closeObserved = false;
      const observedClose = jest.spyOn(fs, 'close').mockImplementation((...args: unknown[]) => {
        const fd = args[0] as number;
        const observe = !closeObserved && fd === recordDescriptor;
        if (observe) closeObserved = true;
        const before = observe ? fs.fstatSync(fd, { bigint: true }) : undefined;
        intercept(realFs.close, (_args, error, values, done) => {
          if (before && !error) try {
            const after = fs.lstatSync(path.join(workloadDirectory, `${key}.json`), { bigint: true });
            const fields = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'gid', 'nlink'] as const;
            console.info('[workload-recovery-close-fields]', fields.filter(field => before[field] !== after[field]));
          } catch { /* Observation cannot change the actual close result. */ }
          answer(error, values, done);
        })(...args);
      });
      let injected = false;
      const fault = jest.spyOn(fs.promises, 'unlink').mockImplementation(async filename => {
        if (!injected && path.resolve(String(filename)) === path.join(workloadDirectory, `${key}.json`)) {
          injected = true; throw ioFault('Owned record unlink fault.');
        }
        return actualUnlink(filename);
      });
      try { await expect(transport.close()).rejects.toThrow(); } finally { fault.mockRestore(); observedClose.mockRestore(); }
      expect(injected).toBe(true);
      expect(() => getPendingWorkloadEnvironment(approved.config, capsule)).toThrow();
      expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
      expectedCloseCount = 2;
      if (mode === 'retire-unknown-parent') {
        const held = `${workloadDirectory}.held-recovery`, preserved = `${workloadDirectory}.preserved-unknown`;
        const before = fs.lstatSync(workloadDirectory, { bigint: true });
        let moved = false;
        try { fs.renameSync(workloadDirectory, held); moved = true; }
        catch (error) {
          if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
          const after = fs.lstatSync(workloadDirectory, { bigint: true });
          expect(after.dev).toBe(before.dev); expect(after.ino).toBe(before.ino);
          expect(fs.existsSync(held)).toBe(false);
          expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
          // The real held Windows witness prevents the replacement itself.
          // Still prove retirement preserves an unrelated namespace object.
          fs.writeFileSync(path.join(workloadDirectory, 'unknown.json'), '{"unknown":"preserve"}', { mode: 0o600 });
          unknownSiblingCreated = true;
        }
        if (moved) {
        fs.mkdirSync(workloadDirectory, { mode: 0o700 });
        const unknown = path.join(workloadDirectory, 'unknown.json');
        fs.writeFileSync(unknown, '{"unknown":"preserve"}', { mode: 0o600 });
        await expect(transport.close()).rejects.toThrow();
        expect(fs.readFileSync(unknown, 'utf8')).toBe('{"unknown":"preserve"}');
        fs.renameSync(workloadDirectory, preserved);
        preservedUnknown = preserved;
        fs.renameSync(held, workloadDirectory);
        expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
        expectedCloseCount = 3;
        }
      }
    }
    if (mode === 'retire-closed-descriptor-retry') {
      expect(recordDescriptor).toBeDefined();
      let injected = false;
      const fault = jest.spyOn(fs, 'close').mockImplementation(intercept(realFs.close, (args, error, values, done) => {
        if (!error && !injected && args[0] === recordDescriptor) { injected = true; done(ioFault('Completed owned close fault.')); return; }
        answer(error, values, done);
      }));
      try { await expect(transport.close()).rejects.toThrow(); } finally { fault.mockRestore(); }
      expect(injected).toBe(true);
      const unrelated = path.join(scratch, 'unrelated-descriptor.json');
      fs.writeFileSync(unrelated, '{"unrelated":"preserve"}');
      for (let count = 0; count < 64; count++) {
        const fd = fs.openSync(unrelated, 'r'); foreignDescriptors.push(fd);
        if (fd === recordDescriptor) break;
      }
      expect(foreignDescriptors).toContain(recordDescriptor);
      expectedCloseCount = 2;
    }
    const retire = async () => {
      await timed('durable-retire', () => transport!.close()); transport = undefined;
    };
    if (mode === 'retired-selected-context') {
    await withBundledFlujoWorkloadAuthorization(admitted.authorization, admittedRequest, async () => {
      await timed('graph-b-prime', () => capturedService.assertEffect());
      await retire();
      await expect(capturedService.assertEffect()).rejects.toThrow();
      expect(() => graphB.getAuthorizedBundledFlujoWorkloadToolNames()).toThrow();
    });
    expect(producer).not.toHaveBeenCalled();
    } else { await retire(); }
    expect(close).toHaveBeenCalledTimes(expectedCloseCount);
    if (unknownSiblingCreated) {
      expect(fs.existsSync(path.join(workloadDirectory, 'unknown.json'))).toBe(true);
      expect(fs.readFileSync(path.join(workloadDirectory, 'unknown.json'), 'utf8')).toBe('{"unknown":"preserve"}');
      // Only the fixture owner removes its own unrelated evidence after proving
      // the actual production retirement preserved it.
      fs.unlinkSync(path.join(workloadDirectory, 'unknown.json'));
    }
    if (preservedUnknown) { fs.rmSync(preservedUnknown, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); preservedUnknown = undefined; }
    expect(fs.readdirSync(workloadDirectory)).toEqual([]);
    expect((await resolveBundledFlujoWorkloadRequest(request())).kind).toBe('denied');
    for (const fd of foreignDescriptors) expect(fs.fstatSync(fd).isFile()).toBe(true);
  } catch (error) {
    try { console.info('[workload-fixture-signal]', cancellation.signal.aborted ? 'aborted' : 'live'); } catch { /* Preserve fixture failure. */ }
    reportRetirementSites(error);
    primaryFailed = true; primaryError = error; throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    clearTimeout(deadline);
    cancellation.abort(new Error('Workload fixture cleanup.'));
    stamp('cleanup:start');
    try { Reflect.deleteProperty(globalThis, serviceKey); } catch (error) { cleanupErrors.push(error); }
    try { await retireQuarantinedAuthority?.(); } catch (error) { cleanupErrors.push(error); }
    try { await transport?.close(); } catch (error) { cleanupErrors.push(error); }
    for (const fd of foreignDescriptors) { try { fs.closeSync(fd); } catch (error) { cleanupErrors.push(error); } }
    if (cleanupErrors.length === 0) try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length) throw new AggregateError(primaryFailed ? [primaryError, ...cleanupErrors] : cleanupErrors,
      'Workload fixture cleanup failed.', primaryFailed ? { cause: primaryError } : undefined);
    stamp('cleanup:settled');
  }
}, WORKLOAD_CASE_MS);
});
