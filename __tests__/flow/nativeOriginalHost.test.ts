import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import type { Model } from '@/shared/types/model';

// Each case starts real child processes and waits for their exit and pipe
// close: 10-35 s per case beside other heavy test files on a busy Windows PC.
const NATIVE_CASE_MS = process.platform === 'win32' ? 90_000 : 30_000;
// A case fails once it stops advancing (watchProgress); this ceiling only
// bounds a case that keeps advancing forever.
const NATIVE_CASE_CEILING_MS = 10 * 60_000;
const STALL_FLOOR_MS = 2 * NATIVE_CASE_MS;
const STALL_SETUP_FACTOR = 10;
const WATCH_TICK_MS = 1_000;

const modelFixture: Model = { id: 'model-test', name: 'offline-native', displayName: 'Offline native',
  provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: 'fixture', maxTurns: 3 } as Model;
let selectedModel = { ...modelFixture };
const queryMock = jest.fn();
jest.mock('@/backend/services/model', () => ({ modelService: {
  getModel: async () => selectedModel, resolveAndDecryptApiKey: async () => selectedModel.ApiKey ? 'offline-fixture-token' : '',
  loadModels: async () => [selectedModel],
} }));
jest.mock('@/backend/services/model/adapters', () => ({ getCompletionAdapter: () =>
  selectedModel.adapter === 'codex-cli'
    ? new (jest.requireActual<typeof import('@/backend/services/model/adapters/codexAdapter')>(
      '@/backend/services/model/adapters/codexAdapter').CodexAdapter)()
    : new (jest.requireActual<typeof import('@/backend/services/model/adapters/claudeSubscriptionAdapter')>(
      '@/backend/services/model/adapters/claudeSubscriptionAdapter').ClaudeSubscriptionAdapter)() }));
jest.mock('@openai/codex-sdk', () => ({ Codex: class {
  constructor() { throw new Error('Native ownership must not use the unowned SDK constructor'); }
} }), { virtual: true });

// Only the model edge is deterministic. Production Original, Persona lease,
// journal, thread wrapper, MCP bridge and born-child registration remain real.
// The separate opt-in live qualification suite proves the real profile mint.
jest.mock('@/backend/services/model/adapters/codexNativeQualification',()=>{
  const profile=Object.freeze({verifiedCliVersion:'offline-fixture',verifiedCliPath:process.execPath,
    verifiedCliSha256:'fixture',verifiedModelCatalogPath:'fixture',verifiedModelCatalogSha256:'fixture'});
  return {qualifyNativeCodex:async()=>profile,assertNativeCodexQualification:(value:unknown)=>{
    if(value!==profile)throw new Error('Fixture qualification capability mismatch');}};
});

jest.mock('@/backend/services/model/adapters/codexRestrictedProfile',()=>{
  const actual=jest.requireActual<typeof import('@/backend/services/model/adapters/codexRestrictedProfile')>('@/backend/services/model/adapters/codexRestrictedProfile');
  return {...actual,assertRestrictedCodexProfile:async()=>process.execPath,prepareRestrictedCodexRuntimeEnvironment:async()=>({
    home:directory,workingDirectory:directory,env:Object.fromEntries(Object.entries(process.env).filter(([key,value])=>value!==undefined&&/^(path|systemroot|windir|comspec|pathext)$/i.test(key))),
    configOverrides:[],modelCatalogPath:path.join(directory,'model-catalog.json'),cleanup:async()=>{},
  })};
});
jest.mock('@/backend/services/model/adapters/codexAppServerProcess', () => {
  const actual = jest.requireActual<typeof import('@/backend/services/model/adapters/codexAppServerProcess')>(
    '@/backend/services/model/adapters/codexAppServerProcess');
  return { ...actual, startOwnedCodexAppServer: async (input: Parameters<typeof actual.startOwnedCodexAppServer>[0]) => {
    if (fixtureCleanupStarted) throw new Error('Native fixture is closing.');
    codexLaunchArguments.push([...(input.args ?? [])]);
    const wire = path.join(directory, 'codex-wire.jsonl');
    let resolveOffered: (() => void) | undefined;
    const offered = new Promise<void>(resolve => { resolveOffered = resolve; });
    phase('Codex transport launch started');
    const transport = await actual.startOwnedCodexAppServer({ ...input, executable: process.execPath,
      args: ['-e', codexChildFixture, wire, codexForeignScope, emitHandoff ? (codexHandoffQueuedItem ? 'handoff-queued' : 'handoff') : ''],
      register: async registration => { if (fixtureCleanupStarted) throw new Error('Native fixture is closing.');
        phase('Codex registration started'); codexRegistrations.push(registration); codexOwners.push(input.owner as import('@/backend/execution/flow/handlers/nativeOriginalHost').NativeOriginalProcessHost);
        let closeObserved = false;
        codexCloseTimes.push(registration.exit.then(async () => {
          phase('Codex original exited');
          await registration.close; phase('Codex pipes closed'); return Date.now();
        }));
        void registration.close.then(() => { closeObserved = true; });
        codexExitWitnesses.push(registration.exit.then(async () => {
          const pipeCloseObservedAtExit = closeObserved;
          if (emitHandoff) await afterHandoffStop?.();
          const reservation = (await ledger()).reservations[0];
          return { pipeCloseObservedAtExit, stateAtExit: reservation.state };
        }));
        await input.register(registration); phase('Codex registration completed'); await beforePrompt?.(); },
      onNotification: message => {
        phase(`Codex notification ${message.method}`);
        codexFrames.push(message);
        input.onNotification(message);
        if (message.method === 'item/completed') resolveOffered?.();
        if (!codexAfterResponseBarrier && message.method === 'turn/started') {
          void (async () => { await afterPrompt?.(); await fs.writeFile(`${wire}.events`, 'ready'); })();
        }
      },
    });
    phase('Codex transport admitted');
    return Object.freeze({ ...transport, request: async (...args: Parameters<typeof transport.request>) => {
      const response = await transport.request(...args);
      if (args[0] === 'turn/start') promptCount++;
      if (args[0] === 'turn/start' && codexAfterResponseBarrier) {
        phase('Codex accepted turn response barrier started');
        await afterPrompt?.();
        phase('Codex after-prompt mutation completed');
        await fs.writeFile(`${wire}.events`, 'ready');
        await Promise.race([offered, transport.registration.close.then(() => {
          throw new Error('Offline producer closed before offering the late item.');
        })]);
        phase('Codex real late item offered before response release');
      }
      return response;
    } });
  } };
});
jest.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: (...args: unknown[]) => queryMock(...args),
  createSdkMcpServer: (value: unknown) => value,
  tool: (name: string, _description: unknown, _schema: unknown, handler: unknown) => ({ name, handler }) }));

import { PersonaFlowDispatcher, personaFlowDispatchId, readWithPersonaFlowAuthority } from '@/backend/services/enduringAgents/personaDispatcher';
import { createPersonaWorkItem } from '@/backend/services/enduringAgents/workItems';
import { createRoleVersion, getPersonaWorkItem, savePersonaWorkItem } from '@/backend/services/enduringAgents/store';
import { stopPersonaGoalRuntime } from '@/backend/services/enduringAgents/goalRuntime';
import { buildTestRoleVersion, createPersonaFromRole, ensureTestRole } from '../enduringAgents/fixtures/personaFactory';
import { runWithWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { loadCollectionItem, saveCollectionItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import type { SharedState } from '@/backend/execution/flow/types';
import { createOwnedCodexThread } from '@/backend/services/model/adapters/codexOwnedThread';
import { createExecutionExtensionContext, registerExecutionExtension, runWithExecutionInput, type ExecutionExtensionAdapter, type ExecutionNativeWorkerRoot } from '@/backend/execution/extensions';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { createNativeInvocationSessionHook, type NativeInvocationSession, type NativeSessionEvent } from '@/backend/execution/flow/handlers/nativeInvocationSession';
import { nativeDigest, createNativeToolPort, createNativeBrokerAuthority, nativeToolInventoryDigest, assertNativeToolPortModelTools } from '@/backend/execution/flow/handlers/nativeToolBroker';
import { prepareNativeInvocation, submitNativeInvocation, nativeInvocationStatus } from '@/backend/execution/flow/handlers/nativeToolJournal';
import { createPersonaNativeOriginalHost, createWorkerNativeOriginalHost, assertNativeOriginalExecutionContext, nativeOriginalSourceReader, nativeOriginalUsesPersonaTools } from '@/backend/execution/flow/handlers/nativeOriginalHost';
import { subflowExecutionAuthority } from '@/backend/execution/flow/executionAuthority';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { flowService } from '@/backend/services/flow';

let directory: string;
let previousData: string | undefined;
let sequence = 0;
let promptCount = 0;
let children: SpawnedProcess[] = [];
let childCloses: Promise<void>[] = [];
const activeClaims = new Set<Promise<void>>();
const activeDispatchers = new Set<{ dispatcher: PersonaFlowDispatcher; personaId: string }>();
let fixtureCleanupStarted = false;
let beforePrompt: (() => Promise<void>) | undefined;
let emitHandoff = false;
let pipeHolderPidFile: string | undefined;
let codexHandoffQueuedItem = false;
let afterHandoffStop: (() => Promise<void>) | undefined;
let afterPrompt: (() => Promise<void>) | undefined;
let transcriptText = 'done';
let lateResultFirst = false;
let offeredLateUsage: unknown;
let codexLaunchArguments: string[][] = [];
let codexRegistrations: import('@/backend/services/model/adapters/codexAppServerProcess').CodexOwnedProcessRegistration[] = [];
let codexFrames: unknown[] = [];
let codexForeignScope = '';
let codexAfterResponseBarrier = false;
const workerModelToolAssertions: Array<{ name: string; server?: string; tool?: string }> = [];
let codexOwners: import('@/backend/execution/flow/handlers/nativeOriginalHost').NativeOriginalProcessHost[] = [];
/** When FLUJO saw the Original's pipes close (wall clock, comparable with the keeper's exit). */
let codexCloseTimes: Array<Promise<number>> = [];
let codexExitWitnesses: Array<Promise<{ pipeCloseObservedAtExit: boolean; stateAtExit: string }>> = [];
const codexChildFixture = `
const fs=require('node:fs'), readline=require('node:readline'), wire=process.argv[1];
let bridgeURL;
process.stdin.on('end',()=>{
 require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},700)'],{stdio:['ignore',process.stdout,process.stderr],windowsHide:true});
 process.exit(0);
});
fs.writeFileSync(wire+'.environment',JSON.stringify({names:Object.keys(process.env), selectedKey:process.env.CODEX_API_KEY==='offline-fixture-token', managedHome:process.env.CODEX_HOME===process.env.HOME}));
const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 fs.appendFileSync(wire,line+'\\n');const m=JSON.parse(line);if(!m.id)return;
 if(m.method==='initialize')send({id:m.id,result:{userAgent:'offline'}});
 else if(m.method==='thread/start'){bridgeURL=m.params.config.mcp_servers?.flujo?.url;send({id:m.id,result:{model:m.params.model,thread:{id:'native_codex_thread'}}});}
 else if(m.method==='turn/start'){
  let threadId=m.params.threadId,turnId='native_codex_turn';
  send({id:m.id,result:{turn:{id:turnId}}});send({method:'turn/started',params:{threadId,turn:{id:turnId}}});
  const tick=setInterval(async()=>{if(!fs.existsSync(wire+'.events'))return;clearInterval(tick);
   if(process.argv[3]==='handoff'||process.argv[3]==='handoff-queued'){
    const rpc=async(method,params)=>{
     const response=await fetch(bridgeURL,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
     const raw=await response.text();const data=raw.split('\\n').find(line=>line.startsWith('data: '));return JSON.parse(data?data.slice(6):raw);
    };
    const tools=await rpc('tools/list',{});const tool=tools.result.tools.find(t=>t.name.startsWith('handoff_to_'));
    const keeperScript='const parent='+process.pid+';const done='+JSON.stringify(wire+'.keeper-exit')+';const tick=setInterval(()=>{try{process.kill(parent,0)}catch{clearInterval(tick);setTimeout(()=>{require("node:fs").writeFileSync(done,String(Date.now()));process.exit(0)},700)}},10);setTimeout(()=>process.exit(0),15000);';
    // The keeper's launcher exits at once, so no tree kill of this Original reaches
    // the keeper: it always holds the pipes for 700 ms after this process exits.
    const launcherScript='require("node:child_process").spawn(process.execPath,["-e",'+JSON.stringify(keeperScript)+'],{stdio:["ignore","inherit","inherit"],windowsHide:true,detached:true}).unref();';
    const launcher=require('node:child_process').spawn(process.execPath,['-e',launcherScript],{stdio:['ignore',process.stdout,process.stderr],windowsHide:true});
    await new Promise(resolve=>launcher.once('exit',resolve));
    fs.writeFileSync(wire+'.mcp',JSON.stringify({name:tool.name,callId:'codex-handoff-1',threadId}));
    if(process.argv[3]==='handoff-queued'){
     let pending=true,sent=0;
     const queued=setInterval(()=>{if(pending&&sent<32){const sequence=++sent;send({method:'item/started',params:{threadId,turnId,item:{id:'native-queued-handoff-item-'+sequence,type:'agentMessage',text:'queued before confirmed handoff'}}});}},5);
     try{await rpc('tools/call',{name:tool.name,arguments:{},_meta:{callId:'codex-handoff-1',threadId}});}
     finally{pending=false;clearInterval(queued);}
     return;
    }
    await rpc('tools/call',{name:tool.name,arguments:{},_meta:{callId:'codex-handoff-1',threadId}});return;
   }
   if(process.argv[2]==='thread')threadId='foreign_thread';
   if(process.argv[2]==='turn')turnId='foreign_turn';
   send({method:'item/started',params:{threadId,turnId,item:{id:'native_user_echo',type:'userMessage',content:[{type:'text',text:'INPUT_ECHO_SENTINEL'}]}}});
   send({method:'item/completed',params:{threadId,turnId,item:{id:'native_codex_item',type:'agentMessage',text:'offline codex done'}}});
   send({method:'thread/tokenUsage/updated',params:{threadId,turnId,tokenUsage:{total:{inputTokens:7,outputTokens:4,cachedInputTokens:0,reasoningOutputTokens:0}}}});
   send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
  },5);
 }
});`;
let observedPrompt: unknown;
let phaseStart: number | undefined;
let caseStartedAt = performance.now();
let caseSetupMs: number | undefined;
let caseSteps: Array<{ step: string; at: number }> = [];
function phase(name: string) {
  const at = performance.now();
  caseSteps.push({ step: name, at });
  if (caseSteps.length > 12) caseSteps.shift();
  if (phaseStart !== undefined) console.info(JSON.stringify({ nativeOriginalHostPhase: name,
    elapsedMs: Math.round(at - phaseStart) }));
}
function setupDone() {
  caseSetupMs ??= performance.now() - caseStartedAt;
}

/**
 * Fails a case that stops advancing. How long it may stay quiet scales with how
 * long this machine took for the case's own setup, and time this process spent
 * frozen (a watch tick arriving late) does not count, so a starved process
 * passes and a real hang fails with the steps it reached.
 */
async function watchProgress<T>(work: Promise<T>): Promise<T> {
  let watch: NodeJS.Timeout | undefined;
  let lastTick = performance.now();
  let frozenMs = 0;
  let frozenSinceStep = caseSteps.at(-1)?.at ?? caseStartedAt;
  const stalled = new Promise<never>((_, reject) => {
    watch = setInterval(() => {
      const now = performance.now();
      const quietSince = caseSteps.at(-1)?.at ?? caseStartedAt;
      if (quietSince !== frozenSinceStep) { frozenSinceStep = quietSince; frozenMs = 0; }
      frozenMs += Math.max(0, now - lastTick - WATCH_TICK_MS);
      lastTick = now;
      const quiet = now - quietSince - frozenMs;
      const allowed = Math.max(STALL_FLOOR_MS, STALL_SETUP_FACTOR * (caseSetupMs ?? 0));
      if (quiet <= allowed) return;
      const trail = caseSteps.map(({ step, at }) => `${step} (+${Math.round(at - caseStartedAt)} ms)`).join(' -> ');
      reject(new Error(`Native host case made no progress for ${Math.round(quiet / 1000)} s `
        + `(this machine allows ${Math.round(allowed / 1000)} s). Steps reached: ${trail || 'none'}.`));
    }, WATCH_TICK_MS);
  });
  try { return await Promise.race([work, stalled]); } finally { clearInterval(watch); }
}

beforeEach(async () => {
  fixtureCleanupStarted = false;
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'native-original-host-'));
  previousData = process.env.FLUJO_DATA_DIR;
  process.env.FLUJO_DATA_DIR = directory;
  selectedModel = { ...modelFixture };
  promptCount = 0; children = []; childCloses = []; beforePrompt = undefined; emitHandoff = false; afterHandoffStop = undefined;
  pipeHolderPidFile = undefined;
  afterPrompt = undefined; transcriptText = 'done';
  lateResultFirst = false; offeredLateUsage = undefined;
  observedPrompt = undefined;
  phaseStart = undefined;
  caseStartedAt = performance.now(); caseSetupMs = undefined; caseSteps = [];
  codexLaunchArguments = []; codexRegistrations = []; codexFrames = []; codexForeignScope = ""; codexExitWitnesses = []; codexCloseTimes = []; codexOwners = []; codexAfterResponseBarrier = false; codexHandoffQueuedItem = false;
  queryMock.mockReset().mockImplementation(({ prompt, options }: {
    prompt: AsyncIterable<unknown>; options: { spawnClaudeCodeProcess: (options: SpawnOptions) => SpawnedProcess;
      env: SpawnOptions['env']; abortController: AbortController };
  }) => {
    if (fixtureCleanupStarted) throw new Error('Native fixture is closing.');
    const forwarded = new AbortController();
    const pipeHolder = pipeHolderPidFile
      && `require("node:fs").writeFileSync(${JSON.stringify(pipeHolderPidFile)},String(process.pid));setTimeout(()=>{},600000)`;
    const childScript = pipeHolder
      ? `process.stdin.resume();process.stdin.on("end",()=>{require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(pipeHolder)}],{stdio:["ignore",process.stdout,process.stderr],windowsHide:true});process.exit(0)});`
      : emitHandoff
      ? 'process.stdin.resume();process.stdin.on("end",()=>{require("node:child_process").spawn(process.execPath,["-e","setTimeout(()=>{},700)"],{stdio:["ignore",process.stdout,process.stderr],windowsHide:true});process.exit(0)});'
      : 'process.stdin.resume();process.stdin.on("end",()=>setTimeout(()=>process.exit(0),150));';
    const child = options.spawnClaudeCodeProcess({ command: process.execPath,
      args: ['-e', childScript],
      env: options.env, signal: forwarded.signal });
    childCloses.push(new Promise<void>(resolve => (child as ChildProcess).once('close', () => resolve())));
    children.push(child);
    phase('child spawned');
    const close = () => child.stdin.end();
    options.abortController.signal.addEventListener('abort', close, { once: true });
    const stream = (async function* () {
      await beforePrompt?.();
      observedPrompt = (await prompt[Symbol.asyncIterator]().next()).value;
      phase('prompt received');
      expect((await ledger()).reservations[0].state).toBe('registered');
      expect(child.exitCode).toBeNull();
      promptCount++;
      await afterPrompt?.();
      if (lateResultFirst) {
        const result = { type: 'result', subtype: 'success', result: transcriptText, session_id: 'offline-fixture',
          num_turns: 1, total_cost_usd: 0.012, duration_ms: 19, usage: { input_tokens: 7, output_tokens: 4 } };
        offeredLateUsage = result;
        yield result;
      }
      yield { type: 'assistant', uuid: 'fixture-assistant', message: { role: 'assistant', content: [{ type: 'text', text: transcriptText }] } };
      if (emitHandoff) {
        const sdk = options as typeof options & {
          mcpServers: { flujo: { tools: { name: string; handler(args: Record<string, unknown>): Promise<unknown> }[] } };
          canUseTool(name: string, args: Record<string, unknown>, options: { toolUseID: string }): Promise<{ behavior: string }>;
        };
        const handoff = sdk.mcpServers.flujo.tools.find(tool => tool.name.startsWith('handoff_to_'))!;
        expect(handoff).toBeDefined();
        expect(await sdk.canUseTool(`mcp__flujo__${handoff.name}`, {}, { toolUseID: 'handoff-fixture-1' }))
          .toMatchObject({ behavior: 'allow' });
        const sdkArgs: Record<string, unknown> = {};
        const pendingHandoff = handoff.handler(sdkArgs);
        sdkArgs.prompt = 'late-sdk-mutation';
        await pendingHandoff;
        expect(child.exitCode).toBeNull();
        const requested = (await ledger()).reservations[0];
        expect(requested.state).not.toBe('released');
        expect(requested.handoff).toMatchObject({ state: 'requested', toolInvocationIds: ['handoff-fixture-1'] });
        await afterHandoffStop?.();
        yield { type: 'assistant', uuid: 'post-handoff', message: { role: 'assistant', content: [{ type: 'text', text: 'must not route before close' }] } };
        return;
      }
      yield { type: 'result', subtype: 'success', result: 'done', session_id: 'offline-fixture',
        num_turns: 1, total_cost_usd: 0.012, duration_ms: 19, usage: { input_tokens: 7, output_tokens: 4 } };
    })();
    return Object.assign(stream, { close });
  });
});
afterEach(async () => {
  // A Jest timeout does not cancel the claim promise. Abort and drain every
  // active dispatcher while its original data root is still selected.
  fixtureCleanupStarted = true;
  const failures: unknown[] = [];
  const collectFailures = (results: PromiseSettledResult<unknown>[]) => {
    for (const result of results) if (result.status === 'rejected') failures.push(result.reason);
  };
  const quiescence = Promise.allSettled([...activeDispatchers].map(({ dispatcher, personaId }) => dispatcher.quiesce(personaId)));
  for (const child of children) {
    try { child.kill('SIGKILL'); } catch (error) { failures.push(error); }
  }
  collectFailures(await Promise.allSettled([...childCloses, ...codexRegistrations.map(async registration => {
    registration.requestStop(); await registration.close;
  })]));
  collectFailures(await quiescence);
  await Promise.allSettled([...activeClaims]);
  stopPersonaGoalRuntime();
  if (failures.length) throw new AggregateError(failures, 'Native fixture cleanup did not settle.');
  if (previousData === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = previousData;
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}, NATIVE_CASE_MS);

async function withClaim(task: (input: FlowRunInput, goalId: string) => Promise<void>,
  after?: (personaId: string, goalId: string) => Promise<void>, production: false | 'no-handoff' | 'handoff' | 'handoff-refusal' | 'child' | 'child-refusal' | 'no-handoff-refusal' = false,
  authorityRevoked = false) {
  if (fixtureCleanupStarted) throw new Error('Native fixture is closing.');
  const claim = runWithWorkspace(`native-host-${process.pid}-${++sequence}`, async () => {
    phase('claim setup started');
    stopPersonaGoalRuntime();
    let roleVersionId: string | undefined;
    if (production === 'no-handoff' || production === 'no-handoff-refusal' || production === 'child' || production === 'child-refusal') {
      await ensureTestRole();
      const version = buildTestRoleVersion();
      version.id = 'rolever_native_no_handoff_v2';
      version.version = 2;
      // A separately authored frozen root Core with a terminal Process. Never
      // strip handoff tools from a dispatched plan or weaken broker admission.
      const core = version.coreFlowTemplate!;
      core.nodes = core.nodes.filter(node => node.data.type !== 'finish');
      core.edges = core.edges.filter(edge => edge.target !== 'test_core_finish');
      if (production === 'child' || production === 'child-refusal') {
        const child = structuredClone(core);
        child.id = 'native_pinned_child';
        child.name = 'Pinned native child';
        child.nodes.find(node => node.data.type === 'process')!.data.properties!.boundModel = 'model-test';
        expect((await flowService.saveFlow(child)).success).toBe(true);
        const call = core.nodes.find(node => node.data.type === 'process')!;
        call.type = 'subflow';
        call.data.type = 'subflow';
        call.data.properties = { subflowId: child.id, inputMode: 'isolated', promptTemplate: 'Offline child task' };
      }
      roleVersionId = (await createRoleVersion(version)).id;
      phase('role authored');
    }
    const { persona } = await createPersonaFromRole({ name: 'Native host fixture', idempotencyKey: 'native-host-persona', autonomyLevel: 'locked', roleVersionId });
    // Process admits the actual saved catalog under its filesystem lease. The
    // shared Persona factory seeds an ordinary OpenAI model; install this
    // suite's selected native model before genuine dispatcher capture.
    await saveItem(StorageKey.MODELS, [{ ...selectedModel }]);
    phase('persona created');
    const goal = await createPersonaWorkItem({ personaId: persona.id, title: 'Offline host contract',
      goal: { successCriteria: 'Offline lifecycle proof', continuationIntervalMs: 10000 } });
    phase('goal created');
    const dispatchId = personaFlowDispatchId(persona.id, 'native-host-round');
    await savePersonaWorkItem({ ...goal, goal: { ...goal.goal!, rounds: 1, roundsInWindow: 1,
      pendingTaskId: goal.id, pendingDispatchId: dispatchId, pendingAttemptKey: 'native-host-round',
      pendingPrompt: 'Offline fixture only', pendingPriority: 'normal' } });
    let observed = false;
    let failure: unknown;
    const dispatcher = new PersonaFlowDispatcher({ dependencies: { runFlow: async input => {
      phase('dispatcher entered');
      observed = true;
      try {
        await task(input, goal.id);
        phase('task assertions completed');
        if (production) {
          phase('production flow started');
          const result = await runFlow(input);
          phase('production flow completed');
          if (production === 'child' && result.status === 'error') {
            throw new Error(`Unexpected owned child flow failure: ${JSON.stringify(result.error)}`);
          }
          expect(result.status).toBe(production === 'handoff-refusal' || production === 'child-refusal' || production === 'no-handoff-refusal' ? 'error' : 'completed');
          if (production === 'handoff') {
            const id = selectedModel.provider === 'codex' ? 'codex-handoff-1' : 'handoff-fixture-1';
            expect(result.messages.flatMap(m => m.tool_calls ?? []).filter(call => call.id === id)).toHaveLength(1);
            expect(result.messages.filter(m => m.role === 'tool' && m.tool_call_id === id)).toHaveLength(1);
          }
          return result;
        }
      } catch (error) { failure = error; }
      return { status: production ? 'error' : 'completed', conversationId: input.conversationId!, runId: input.runId!,
        outputText: 'fixture', messages: [], sharedState: {} as SharedState } satisfies FlowRunResult;
    } } });
    if (fixtureCleanupStarted) throw new Error('Native fixture is closing.');
    const active = { dispatcher, personaId: persona.id };
    activeDispatchers.add(active);
    try {
      await dispatcher.submit({ personaId: persona.id, idempotencyKey: 'native-host-round', kind: 'assignment',
        source: { kind: 'assignment', sourceId: goal.id }, flowInput: { source: 'internal', prompt: 'offline fixture', mode: 'conversation', requireApproval: false, onApprovalRequired: 'fail' } },
      { startPump: false });
      phase('dispatch submitted');
      setupDone();
      if (authorityRevoked || production === 'handoff-refusal' || production === 'no-handoff-refusal') {
        try { await dispatcher.pump(persona.id); }
        catch (error) { expect(error).toMatchObject({ code: 'PERSONA_GOAL_NOT_CURRENT' }); }
      } else await dispatcher.pump(persona.id);
      phase('dispatcher pump completed');
      expect(observed).toBe(true);
      if (failure) {
        if (production === 'handoff-refusal' || production === 'no-handoff-refusal') expect(failure).toMatchObject({ code: 'PERSONA_GOAL_NOT_CURRENT' });
        else throw failure;
      }
      await after?.(persona.id, goal.id);
    } finally {
      await dispatcher.quiesce(persona.id);
      activeDispatchers.delete(active);
      phase('dispatcher quiesced');
    }
  });
  activeClaims.add(claim);
  // A stalled claim stays registered until it settles, so cleanup still drains it.
  void claim.finally(() => activeClaims.delete(claim)).catch(() => undefined);
  await watchProgress(claim);
}

async function prepare(input: FlowRunInput, observeSession?: (session: NativeInvocationSession) => void | Promise<void>) {
  const node = input.flowDefinition!.nodes.find(value => value.data.type === 'process')!;
  const state = { conversationId: input.conversationId!, logicalRunId: input.runId!, flowId: input.flowDefinition!.id,
    flowSnapshot: input.flowDefinition!, currentNodeId: node.id, source: 'api', status: 'running', runDepth: 0,
    createdAt: Date.now(), updatedAt: Date.now(), messages: [], personaAttribution: input.personaAttribution } as unknown as SharedState;
  await saveCollectionItem('conversations', state.conversationId!, state);
  Object.defineProperty(state, 'executionAuthority', { value: input.executionAuthority, enumerable: false });
  FlowExecutor.conversationStates.set(state.conversationId!, state);
  const host = await createPersonaNativeOriginalHost({ authority: input.executionAuthority,
    conversationId: input.conversationId, runId: input.runId, nodeId: node.id,
    modelId: node.data.properties!.boundModel as string });
  const sessionHook = observeSession ? createNativeInvocationSessionHook({ ...host!.session,
    publish: async session => {
      await host!.session.publish(session);
      await observeSession?.(session);
    },
  }) : host!.session;
  const invoke = () => (ModelHandler as unknown as { generateCompletion: (...args: unknown[]) => Promise<{ success: boolean }> })
    .generateCompletion('model-test', '', [{ id: 'user-fixture', role: 'user', content: 'offline', timestamp: 1 }], [], {
      conversationId: input.conversationId, runId: input.runId, nodeId: node.id, archiveModelTurns: true, maxTurns: 3,
      nativeBrokerAuthority: host!.broker, nativeInvocationSessionHook: sessionHook, nativeOriginalProcessHost: host!.process,
      durableContext: { executionAuthority: input.executionAuthority, personaAttribution: input.personaAttribution },
      signal: input.executionAuthority!.signal,
    });
  return { host: host!, invoke, node, state };
}
async function ledger() {
  for (const folder of ['host-ledger', 'worker-host-ledger']) {
    const directory = path.join(getWorkspaceDataDir(), 'db', 'native-session-origins', folder);
    const files = await fs.readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    if (files.length === 1) return JSON.parse(await fs.readFile(path.join(directory, files[0]), 'utf8'));
    if (files.length > 1) throw new Error('Ambiguous fixture Original ledger');
  }
  throw new Error('Fixture Original ledger is unavailable');
}



/** Deterministic trusted-adapter enrollment records; no cloud Worker, account
 * or live provider is present. Source context, journals and child are real. */
async function withWorkerClaim(task: (input: {
  host: NonNullable<Awaited<ReturnType<typeof createWorkerNativeOriginalHost>>>;
  invoke: () => Promise<{ success: boolean }>;
  autoInvoke: () => Promise<{ success: boolean }>;
  enrollment: { active: boolean; root: ExecutionNativeWorkerRoot };
  context: ReturnType<typeof createExecutionExtensionContext>;
  state: SharedState;
  workerLedger: () => Promise<{ version: number; kind: string; workerId: string; reservations: Record<string, unknown>[] }>;
}) => Promise<void>) {
  const claim = runWithWorkspace(`native-worker-${process.pid}-${++sequence}`, async () => {
    phase('worker claim setup started');
    selectedModel = { ...modelFixture, name: 'gpt-6-luna', provider: 'codex', adapter: 'codex-cli', ApiKey: '', reasoningEffort: 'medium' };
    const flow = { id: 'flow-worker-owned', name: 'Owned Worker fixture', nodes: [{ id: 'node-worker-owned',
      position: { x: 0, y: 0 }, data: { type: 'process', name: 'Worker', properties: { boundModel: 'model-test', maxTurns: 3 } } }], edges: [] } as unknown as NonNullable<SharedState['flowSnapshot']>;
    const state = { conversationId: 'worker-root-conversation', logicalRunId: 'worker-logical-run', flowId: flow.id,
      flowSnapshot: flow, currentNodeId: 'node-worker-owned', source: 'api', status: 'running', runDepth: 0,
      createdAt: Date.now(), updatedAt: Date.now(), messages: [] } as unknown as SharedState;
    const enrollment = { active: true, root: { version: 1, workerId: 'worker-enrolled-fixture', goalId: 'goal-worker-fixture',
      fleetRunId: 'fleet-root-fixture', rootConversationId: state.conversationId!, logicalRunId: state.logicalRunId!,
      workspace: `native-worker-${process.pid}-${sequence}`, targetDigest: 'a'.repeat(64), flowDigest: nativeDigest(flow),
      leaseEpoch: 'source-worker-lease-fixture', modelId: 'model-test', modelDigest: nativeDigest({
        id: selectedModel.id, name: selectedModel.name, adapter: selectedModel.adapter, provider: selectedModel.provider,
        maxTurns: selectedModel.maxTurns, temperature: selectedModel.temperature, reasoningEffort: selectedModel.reasoningEffort,
        fallbackPolicy: selectedModel.fallbackPolicy,
      }) } satisfies ExecutionNativeWorkerRoot };
    const assertCurrent = async () => { if (!enrollment.active) throw new Error('Fixture Worker admission revoked'); };
    const adapter: ExecutionExtensionAdapter = {
      isProtectedServer: () => false, assertServerConfig: () => {}, assertRun: assertCurrent,
      bindRun: async () => {}, signal: () => controller.signal,
      commit: async (_context, mutation) => { await assertCurrent(); return mutation(); },
      protectedServer: () => 'fixture-worker', authorizeHandoffs: () => {}, assertModelTool: async (_context, name, advertised) => {
        await assertCurrent();
        workerModelToolAssertions.push({ name, server: advertised?.server, tool: advertised?.tool });
        if (advertised && (advertised.server !== 'fixture-worker' || advertised.tool !== 'worker_read_file')) {
          throw new Error('Fixture Worker rejected a foreign MCP binding');
        }
      },
      assertDispatch: assertCurrent, normalizeArguments: (_context, _tool, args) => args,
      requestMeta: async () => ({}), validateResult: (_context, _tool, result) => result,
      nativeWorkerRoot: async () => { await assertCurrent(); return structuredClone(enrollment.root); },
    };
    const controller = new AbortController();
    const restore = registerExecutionExtension(adapter);
    workerModelToolAssertions.length = 0;
    const context = createExecutionExtensionContext(adapter, enrollment);
    Object.defineProperty(state, 'executionExtensionContext', { value: context, enumerable: false, configurable: true });
    state.executionExtensionOwned = true;
    await saveCollectionItem('conversations', state.conversationId!, state);
    FlowExecutor.conversationStates.set(state.conversationId!, state);
    try {
      const host = (await createWorkerNativeOriginalHost({ context, conversationId: state.conversationId,
        runId: state.logicalRunId, nodeId: 'node-worker-owned', modelId: 'model-test' }))!;
      expect(host).toBeDefined();
      phase('worker host created');
      setupDone();
      const invoke = () => runWithExecutionInput({ executionExtensionContext: context, conversationId: state.conversationId,
        runId: state.logicalRunId }, () => (ModelHandler as unknown as { generateCompletion: (...args: unknown[]) => Promise<{ success: boolean }> })
        .generateCompletion('model-test', '', [{ id: 'worker-user-fixture', role: 'user', content: 'offline', timestamp: 1 }], [], {
          conversationId: state.conversationId, runId: state.logicalRunId, nodeId: 'node-worker-owned', archiveModelTurns: true, maxTurns: 3,
          nativeBrokerAuthority: host.broker, nativeInvocationSessionHook: host.session, nativeOriginalProcessHost: host.process,
          executionExtensionContext: context, durableContext: { executionExtensionContext: context }, signal: controller.signal,
        }));
      const workerLedger = async () => {
        const folder = path.join(getWorkspaceDataDir(), 'db', 'native-session-origins', 'worker-host-ledger');
        const files = await fs.readdir(folder);
        return JSON.parse(await fs.readFile(path.join(folder, files.find(file => file.endsWith('.json'))!), 'utf8'));
      };
      const autoInvoke = () => runWithExecutionInput({ executionExtensionContext: context, conversationId: state.conversationId,
        runId: state.logicalRunId }, () => ModelHandler.callModel({ modelId: 'model-test', prompt: '',
          messages: [{ id: 'worker-auto-fixture', role: 'user', content: 'automatic offline Source host', timestamp: 1 }], tools: [],
          conversationId: state.conversationId, runId: state.logicalRunId, nodeId: 'node-worker-owned',
          executionExtensionContext: context, archiveModelTurns: true, maxTurns: 3, unattended: true,
          nodeName: 'Worker',
        }));
      await task({ host, invoke, autoInvoke, enrollment, context, state, workerLedger });
    } finally { restore(); FlowExecutor.conversationStates.delete(state.conversationId!); }
  });
  activeClaims.add(claim);
  void claim.finally(() => activeClaims.delete(claim)).catch(() => undefined);
  await watchProgress(claim);
}


describe('Worker roots from trusted Source execution contexts / offline model edge', () => {
  it('forwards the actual Worker context from its Original broker into MCP dispatch', async () => {
    await withWorkerClaim(async ({ host, context, state }) => {
      const tools=[{type:'function' as const,function:{name:'owned_worker_read',parameters:{type:'object',properties:{}}}}];
      const mapping={owned_worker_read:{server:'fixture-worker',tool:'worker_read_file',clientGeneration:7,schemaHash:'fixture-schema'}};
      const receipt=await prepareNativeInvocation({conversationId:state.conversationId!,runId:state.logicalRunId!,nodeId:'node-worker-owned',
        modelId:'model-test',leaseEpoch:host.broker.leaseEpoch,inventoryDigest:nativeToolInventoryDigest(tools,mapping),inputDigest:'fixture',attemptOrdinal:1});
      await submitNativeInvocation(receipt);
      const callTool=jest.fn(async(...args:unknown[])=>{expect(args[10]).toBe(context);return {success:true,data:{content:[{type:'text',text:'fixture'}]}};});
      const service={getClient:()=>({}),getClientGeneration:()=>7,getToolSchemaHash:()=> 'fixture-schema',callTool} as unknown as Parameters<typeof createNativeToolPort>[0]['service'];
      const input={receipt,tools,toolNameMap:mapping,service,signal:new AbortController().signal,
        authority:createNativeBrokerAuthority(host.broker.leaseEpoch,async()=>{}),originalProcessHost:host.process,executionExtensionContext:context};
      expect(()=>createNativeToolPort({...input,executionExtensionContext:{} as never})).toThrow('held');
      const port=createNativeToolPort(input);
      const result=await port.dispatch({toolInvocationId:'fixture-context-forward',name:'owned_worker_read',args:{path:'repo/file'},signal:input.signal});
      expect(result.result.isError).not.toBe(true);expect(callTool).toHaveBeenCalledTimes(1);expect(promptCount).toBe(0);
    });
  }, NATIVE_CASE_CEILING_MS);
  it('validates sealed Native MCP bindings only under their genuine Worker context and live authority', async () => {
    await withWorkerClaim(async ({ host, context, state, enrollment }) => {
      const toolName = 'owned_worker_read';
      const tools: Parameters<typeof createNativeToolPort>[0]['tools'] = [
        { type: 'function', function: { name: toolName, parameters: { type: 'object', properties: {} } } },
      ];
      let attemptOrdinal = 0;
      const makePort = async (server: string, tool: string) => {
        const mapping = { [toolName]: { server, tool, clientGeneration: 7, schemaHash: 'fixture-schema' } };
        const receipt: Parameters<typeof createNativeToolPort>[0]['receipt'] = {
          invocationId: `00000000-0000-4000-8000-${String(++attemptOrdinal).padStart(12, '0')}`,
          owner: { conversationId: state.conversationId!, runId: state.logicalRunId!, nodeId: 'node-worker-owned',
            modelId: 'model-test', leaseEpoch: host.broker.leaseEpoch,
            inventoryDigest: nativeToolInventoryDigest(tools, mapping), inputDigest: `model-tool-${server}-${attemptOrdinal}`,
            attemptOrdinal }, state: 'prepared', createdAt: Date.now(),
        };
        const controller = new AbortController();
        const service = {} as Parameters<typeof createNativeToolPort>[0]['service'];
        const port = createNativeToolPort({ receipt, tools, toolNameMap: mapping,
          service,
          authority: host.broker, signal: controller.signal, originalProcessHost: host.process,
          executionExtensionContext: context });
        return { port, controller };
      };

      workerModelToolAssertions.length = 0;
      const { port } = await makePort('fixture-worker', 'worker_read_file');
      await assertNativeToolPortModelTools(port, context);
      expect(workerModelToolAssertions).toEqual([{ name: toolName, server: 'fixture-worker', tool: 'worker_read_file' }]);
      await expect(assertNativeToolPortModelTools(port, {} as never)).rejects.toThrow('Source context changed');
      await expect(assertNativeToolPortModelTools({} as never, context)).rejects.toThrow('in-process capability');

      const cancelled = await makePort('fixture-worker', 'worker_read_file');
      cancelled.port.cancel();
      await expect(assertNativeToolPortModelTools(cancelled.port, context)).rejects.toThrow();

      const foreign = await makePort('foreign-worker', 'worker_read_file');
      await expect(assertNativeToolPortModelTools(foreign.port, context)).rejects.toThrow('foreign MCP binding');
      expect(workerModelToolAssertions.at(-1)).toEqual({ name: toolName, server: 'foreign-worker', tool: 'worker_read_file' });

      enrollment.active = false;
      await expect(assertNativeToolPortModelTools(port, context)).rejects.toThrow();
    });
  }, NATIVE_CASE_CEILING_MS);
  it('acquires the Worker host through production callModel instead of caller-supplied native capabilities', async () => {
    await withWorkerClaim(async ({ autoInvoke, workerLedger }) => {
      expect(await autoInvoke()).toMatchObject({ success: true });
      expect(promptCount).toBe(1);
      expect((await workerLedger()).reservations[0]).toMatchObject({ state: 'released', sdkOutcome: 'completed', exit: { code: 0, signal: null } });
    });
  }, NATIVE_CASE_CEILING_MS);
  it('uses actual Worker lineage and its separate journal with no Persona attribution', async () => {
    await withWorkerClaim(async ({ host, invoke, context, workerLedger }) => {
      assertNativeOriginalExecutionContext(host.process, context);
      expect(nativeOriginalUsesPersonaTools(host.process)).toBe(false);
      expect(() => nativeOriginalUsesPersonaTools({})).toThrow('held');
      expect(() => assertNativeOriginalExecutionContext(host.process)).toThrow('held');
      expect(() => assertNativeOriginalExecutionContext(host.process, {} as never)).toThrow('held');
      const result = await invoke();
      if (!result.success) throw new Error(JSON.stringify(result));
      expect(result).toMatchObject({ success: true });
      expect(promptCount).toBe(1);
      const saved = await workerLedger();
      expect(saved).toMatchObject({ version: 2, kind: 'worker', workerId: 'worker-enrolled-fixture',
        reservations: [{ state: 'released', sdkOutcome: 'completed', exit: { code: 0, signal: null } }] });
      const reservation = saved.reservations[0];
      const origin = JSON.parse(await fs.readFile(path.join(getWorkspaceDataDir(), 'db', 'native-session-origins',
        `${reservation.invocationId}.json`), 'utf8'));
      expect(origin.descriptor.lineage).toMatchObject({ workerId: 'worker-enrolled-fixture', goalId: 'goal-worker-fixture',
        fleetRunId: 'fleet-root-fixture', rootConversationId: 'worker-root-conversation' });
      await expect(fs.access(path.join(getWorkspaceDataDir(), 'db', 'native-session-origins', 'host-ledger')))
        .rejects.toMatchObject({ code: 'ENOENT' });
    });
  }, NATIVE_CASE_CEILING_MS);
  it.each(['revoked', 'target-drift'] as const)('refuses first prompt after %s and retains the Original hold', async condition => {
    await withWorkerClaim(async ({ invoke, enrollment, workerLedger }) => {
      beforePrompt = async () => {
        if (condition === 'revoked') enrollment.active = false;
        else enrollment.root.targetDigest = 'b'.repeat(64);
      };
      expect((await invoke()).success).toBe(false);
      expect(promptCount).toBe(0);
      expect((await workerLedger()).reservations[0].state).not.toBe('released');
    });
  }, NATIVE_CASE_CEILING_MS);
  it('refuses caller contexts, child root relabeling and changed model attestations before an SDK child', async () => {
    await withWorkerClaim(async ({ enrollment, context, state }) => {
      const input = { context, conversationId: state.conversationId, runId: state.logicalRunId,
        nodeId: 'node-worker-owned', modelId: 'model-test' };
      await expect(createWorkerNativeOriginalHost({ ...input, context: {} as never })).rejects.toThrow('trusted_execution_context_required');
      state.runDepth = 1;
      await expect(createWorkerNativeOriginalHost(input)).rejects.toThrow('execution_native_worker_child_invalid');
      state.runDepth = 0;
      enrollment.root.modelDigest = '0'.repeat(64);
      await expect(createWorkerNativeOriginalHost(input)).rejects.toThrow('execution_native_worker_root_invalid');
      expect(promptCount).toBe(0);
    });
  }, NATIVE_CASE_CEILING_MS);
});
describe('Original host with real Persona lease and actual child / offline SDK edge', () => {
  function selectCodex() {
    selectedModel = { ...modelFixture, name: 'gpt-6-luna', provider: 'codex', adapter: 'codex-cli', ApiKey: '', reasoningEffort: 'medium' };
  }
  it.each(['goal', 'model', 'model-before-retention'])('refuses a retained live child after %s authority changes', async drift => {
    await withClaim(async (input, goalId) => {
      let original!: NativeInvocationSession;
      const prepared = await prepare(input, async value => { original = value; });
      const source = nativeOriginalSourceReader(prepared.host.process);
      afterPrompt = async () => {
        const descriptor = original.descriptor;
        const owner = { invocationId: descriptor.receipt.invocationId, workerId: descriptor.lineage.workerId,
          goalId: descriptor.lineage.goalId, fleetRunId: descriptor.lineage.fleetRunId,
          rootConversationId: descriptor.lineage.rootConversationId, workspace: descriptor.lineage.workspace,
          conversationId: descriptor.receipt.owner.conversationId, logicalRunId: descriptor.receipt.owner.runId,
          nodeId: descriptor.receipt.owner.nodeId,
          generation: `source-${nativeDigest([descriptor.lineage.installationId, descriptor.receipt.owner.leaseEpoch])}` };
        const generation = Object.freeze({ nonce: 'source-revocation-fixture' });
        if (drift === 'model-before-retention') {
          selectedModel = { ...selectedModel, maxTurns: 4 };
          await expect(source.retainLive(original, owner, generation)).rejects.toThrow('held');
          return;
        }
        const { handle } = await source.retainLive(original, owner, generation);
        phase('live child retained');
        expect(await source.probeLive(handle, owner, generation)).toBe(handle);
        if (drift === 'goal') {
          const goal = (await getPersonaWorkItem(input.personaAttribution!.personaId, goalId))!;
          await savePersonaWorkItem({ ...goal, goal: { ...goal.goal!, state: 'paused' } });
          phase('goal paused');
        } else selectedModel = { ...selectedModel, maxTurns: 4 };
        expect(await source.probeLive(handle, owner, generation)).toBeNull();
        phase('retained child refused');
      };
      try {
        const result = await prepared.invoke();
        phase('invocation settled');
        expect(result.success).toBe(false);
        if (drift === 'goal') expect(result).toMatchObject({ error: { code: 'flow_execution_authority_lost' } });
        expect((await ledger()).reservations[0].state).not.toBe('released');
      } finally { FlowExecutor.conversationStates.delete(prepared.state.conversationId!); }
    }, undefined, false, drift === 'goal');
  }, NATIVE_CASE_CEILING_MS);
  it('holds a Claude Original and never certifies stream completion when query close fails', async () => {
    const originalQuery = queryMock.getMockImplementation()!;
    queryMock.mockImplementation((...args: unknown[]) => {
      const response = originalQuery(...args) as AsyncGenerator<unknown> & { close(): void };
      const close = response.close;
      response.close = () => { close(); throw new Error('offline close failure'); };
      return response;
    });
    await withClaim(async input => {
      const events: NativeSessionEvent[] = [];
      const { invoke, state } = await prepare(input, session => { session.subscribe(event => events.push(event)); });
      try {
        expect((await invoke()).success).toBe(false);
        expect(queryMock).toHaveBeenCalledTimes(1);
        expect(promptCount).toBe(1);
        expect(events.some(event => event.kind === 'sdk-finished')).toBe(false);
        const reservation = (await ledger()).reservations[0];
        expect(reservation.state).not.toBe('released');
        const archive = path.join(getWorkspaceDataDir(), 'db', 'model-turns', reservation.owner.conversationId);
        const outcome = JSON.parse(await fs.readFile(path.join(archive, `${reservation.invocationId}.outcome.json`), 'utf8'));
        expect(outcome.outcome).toBe('error');
      } finally { FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);
  it.each(['pause', 'dispatch-drift'])('refuses actual %s while an additional held Native goal guard is awaiting', async mode => {
    await withClaim(async (input, goalId) => {
      const personaId = input.personaAttribution!.personaId;
      let reached!: () => void;
      let resume!: () => void;
      const started = new Promise<void>(resolve => { reached = resolve; });
      const continuation = new Promise<void>(resolve => { resume = resolve; });
      const attempt = readWithPersonaFlowAuthority(input.executionAuthority!, assertCurrent => assertCurrent(async () => {
        const observed = await getPersonaWorkItem(personaId, goalId);
        expect(observed?.goal?.state).toBe('active');
        reached();
        await continuation;
      }));
      const refused = expect(attempt).rejects.toMatchObject({ code: 'PERSONA_GOAL_NOT_CURRENT' });
      await started;
      try {
        const goal = (await getPersonaWorkItem(personaId, goalId))!;
        await savePersonaWorkItem({ ...goal, goal: { ...goal.goal!,
          ...(mode === 'pause' ? { state: 'paused' as const } : { pendingDispatchId: 'foreign-dispatch' }) } });
      } finally { resume(); }
      await refused;
    }, async () => {
      expect(children).toHaveLength(0);
      expect(codexRegistrations).toHaveLength(0);
    }, 'no-handoff-refusal');
  }, NATIVE_CASE_CEILING_MS);

  it('runs a genuine Codex Original through its owned public app-server and releases only after exit and pipe close', async () => {
    selectedModel = { ...modelFixture, provider: 'codex', adapter: 'codex-cli' } as Model;
    const canaries = ['FLUJO_SNAPSHOT_CONTROL_TOKEN', 'FLUJO_PRIVATE_OWNER_GRANT', 'MCP_SECRET',
      'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS', 'NODE_PATH'];
    const previous = canaries.map(name => process.env[name]);
    for (const name of canaries) process.env[name] = 'offline-private-env-canary';
    // NODE_OPTIONS is deliberately syntactically valid: it must still be absent in the child.
    process.env.NODE_OPTIONS = '--no-warnings';
    try {
    await withClaim(async () => {
      afterPrompt = async () => {
        const replay = createOwnedCodexThread({ host: codexOwners[0], env: { NODE_ENV: 'production' }, config: {},
          options: { model: selectedModel.name, workingDirectory: directory }, maxTurns: 3 });
        const attempt = await replay.runStreamed('unauthorized successor', {});
        await expect(attempt.events.next()).rejects.toThrow('held');
        expect(codexRegistrations).toHaveLength(1);
        expect((await ledger()).reservations[0].codexBudget)
          .toMatchObject({ scope: 'outer-turn', admittedTurns: 1, maxTurns: 3 });
      };
    }, async (_personaId, goalId) => {
      const environment = JSON.parse(await fs.readFile(path.join(directory, 'codex-wire.jsonl.environment'), 'utf8'));
      expect(environment).toMatchObject({ selectedKey: true, managedHome: true });
      for (const name of canaries) expect(environment.names).not.toContain(name);
      expect(queryMock).not.toHaveBeenCalled();
      expect(codexRegistrations).toHaveLength(1);
      expect(codexFrames).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'turn/completed' })]));
      const saved = await ledger();
      expect(saved.goalId).toBe(goalId);
      expect(saved.reservations).toHaveLength(1);
      expect(saved.reservations[0]).toMatchObject({ state: 'released', sdkOutcome: 'completed',
        sdkUsage: { source: 'codex-app-server-turn', outerTurns: 1, inputTokens: 7, outputTokens: 4 },
        exit: { code: 0, signal: null } });
      expect(saved.reservations[0].codexBudget).toMatchObject({ scope: 'outer-turn', admittedTurns: 1, completedTurns: 1, maxTurns: 3 });
      expect(saved.reservations[0].identity.processBirthMarkerV2).toBeTruthy();
      expect(await codexExitWitnesses[0]).toMatchObject({ pipeCloseObservedAtExit: false });
      expect((await codexExitWitnesses[0]).stateAtExit).not.toBe('released');
      const wire = (await fs.readFile(path.join(directory, 'codex-wire.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      expect(wire.map(message => message.method)).toEqual(['initialize', 'initialized', 'thread/start', 'turn/start']);
      const args = codexLaunchArguments[0];
      expect(args).toContain('features.code_mode_host=true');
      expect(args).toContain('features.shell_tool=false');
      expect(args).toContain('project_root_markers=[]');
      expect(args.some(value => value.startsWith('projects={') && value.endsWith('={trust_level="untrusted"}}'))).toBe(true);
      expect(args.some(value => value.startsWith('forced_login_method='))).toBe(false);
      const threadConfig = wire.find(message => message.method === 'thread/start').params.config;
      expect(threadConfig.features).toMatchObject({ code_mode_host: true, shell_tool: false, multi_agent: false });
      expect(threadConfig).not.toHaveProperty('forced_login_method');
      expect(args.some(value => value.startsWith('mcp_servers.'))).toBe(false);
      if (threadConfig.mcp_servers?.flujo?.url) {
        expect(args.some(value => value.includes(threadConfig.mcp_servers.flujo.url))).toBe(false);
      }
    }, 'no-handoff');
    } finally { canaries.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index];
    }); }
  }, NATIVE_CASE_CEILING_MS);
  it.each(['none', 'pending', 'terminal', 'missing-exit', 'usage', 'archive-success'] as const)(
    'retries a failed exited Persona root only with complete failure proof (case=%s)', async condition => {
      selectedModel = { ...modelFixture, provider: 'codex', adapter: 'codex-cli' } as Model;
      codexForeignScope = 'thread';
      await withClaim(async () => {}, async (personaId, goalId) => {
        let before = await ledger();
        const failed = before.reservations[0];
        expect(failed).toMatchObject({ state: 'exited', sdkOutcome: 'error', exit: { code: 0, signal: null } });
        expect(failed.sdkUsage).toBeUndefined();
        const journal = path.join(getWorkspaceDataDir(), 'db', 'native-tool-journal');
        const callFile = path.join(journal, 'calls', `${failed.invocationId}.json`);
        const callBytes = await fs.readFile(callFile);
        if (condition === 'pending' || condition === 'terminal') {
          const toolDirectory = path.join(journal, 'tools', failed.invocationId);
          await fs.mkdir(toolDirectory, { recursive: true });
          await fs.writeFile(path.join(toolDirectory, `${'a'.repeat(64)}.json`), JSON.stringify({ state: condition }));
        } else if (condition === 'missing-exit' || condition === 'usage') {
          const folder = path.join(getWorkspaceDataDir(), 'db', 'native-session-origins', 'host-ledger');
          if (condition === 'missing-exit') delete before.reservations[0].exit;
          else before.reservations[0].sdkUsage = { source: 'codex-app-server-turn', inputTokens: 1 };
          await fs.writeFile(path.join(folder, (await fs.readdir(folder))[0]), JSON.stringify(before));
        } else if (condition === 'archive-success') {
          const outcomeFile = path.join(getWorkspaceDataDir(), 'db', 'model-turns', failed.owner.conversationId,
            `${failed.invocationId}.outcome.json`);
          const outcome = JSON.parse(await fs.readFile(outcomeFile, 'utf8'));
          await fs.writeFile(outcomeFile, JSON.stringify({ ...outcome, outcome: 'completed' }));
        }
        before = await ledger();
        codexForeignScope = '';
        const goal = (await getPersonaWorkItem(personaId, goalId))!;
        const retryKey = 'native-host-retry';
        const dispatchId = personaFlowDispatchId(personaId, retryKey);
        await savePersonaWorkItem({ ...goal, goal: { ...goal.goal!, state: 'active', rounds: 2, roundsInWindow: 2,
          pendingTaskId: goalId, pendingDispatchId: dispatchId, pendingAttemptKey: retryKey,
          pendingPrompt: 'Continue the goal after the failed round', pendingPriority: 'normal' } });
        const retried = jest.fn(runFlow);
        const dispatcher = new PersonaFlowDispatcher({ dependencies: { runFlow: retried } });
        const active = { dispatcher, personaId };
        activeDispatchers.add(active);
        try {
          await dispatcher.submit({ personaId, idempotencyKey: retryKey, kind: 'assignment',
            source: { kind: 'assignment', sourceId: goalId },
            flowInput: { source: 'internal', prompt: 'Continue', mode: 'conversation', requireApproval: false, onApprovalRequired: 'fail' },
          }, { startPump: false });
          await dispatcher.pump(personaId);
          const after = await ledger();
          if (condition === 'none') {
            expect(retried).toHaveBeenCalledTimes(1);
            expect(after.reservations).toHaveLength(2);
            expect(after.reservations[0]).toMatchObject({ ...failed, state: 'released',
              retryRetirement: { reason: 'failed-without-tools', failedReservationDigest: nativeDigest(failed), dispatchId, round: 2 } });
            expect(after.reservations[1]).toMatchObject({ state: 'released', sdkOutcome: 'completed' });
          } else {
            expect(retried).not.toHaveBeenCalled();
            expect(after).toEqual(before);
          }
          expect(await fs.readFile(callFile)).toEqual(callBytes);
          expect((await nativeInvocationStatus(failed.invocationId, failed.owner)).state).toBe('unknown');
          await expect(prepareNativeInvocation({ ...failed.owner, leaseEpoch: 'replacement' })).rejects.toThrow(/unresolved/);
        } finally {
          await dispatcher.quiesce(personaId);
          activeDispatchers.delete(active);
        }
      }, 'no-handoff-refusal');
    }, NATIVE_CASE_CEILING_MS);

  it.each(['before-prompt', 'after-prompt', 'foreign-thread', 'foreign-turn'])(
    'holds a real Codex Original for %s without accepting transcript, usage or release', async mode => {
      if (mode === 'after-prompt') { phaseStart = performance.now(); phase('Codex after-prompt control started'); }
      codexAfterResponseBarrier = mode === 'after-prompt';
      selectedModel = { ...modelFixture, provider: 'codex', adapter: 'codex-cli' } as Model;
      codexForeignScope = mode === 'foreign-thread' ? 'thread' : mode === 'foreign-turn' ? 'turn' : '';
      const events: string[] = [];
      const unsubscribe = executionEventBus.subscribeGlobal(({ event }) => events.push(JSON.stringify(event)));
      try {
        await withClaim(async (input, goalId) => {
          const revoke = async () => {
            expect((await ledger()).reservations[0].state).toBe('registered');
            const goal = (await getPersonaWorkItem(input.personaAttribution!.personaId, goalId))!;
            await savePersonaWorkItem({ ...goal, goal: { ...goal.goal!, state: 'paused' } });
          };
          if (mode === 'before-prompt') beforePrompt = revoke;
          if (mode === 'after-prompt') afterPrompt = revoke;
        }, async () => {
          expect(queryMock).not.toHaveBeenCalled();
          expect(codexRegistrations).toHaveLength(1);
          const reservation = (await ledger()).reservations[0];
          expect(reservation.state).not.toBe('released');
          expect(reservation.sdkUsage).toBeUndefined();
          expect(events.join('\n')).not.toContain('offline codex done');
          const saved = await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined);
          expect(JSON.stringify(saved?.messages)).not.toContain('offline codex done');
          if (mode === 'before-prompt') {
            await expect(fs.access(path.join(directory, 'codex-wire.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
          } else {
            expect(codexFrames).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'item/completed',
              params: expect.objectContaining({ item: expect.objectContaining({ text: 'offline codex done' }) }) })]));
            const wire = await fs.readFile(path.join(directory, 'codex-wire.jsonl'), 'utf8');
            expect(wire).toContain('turn/start');
          }
        }, 'no-handoff-refusal');
      } finally { unsubscribe(); }
    }, NATIVE_CASE_CEILING_MS);
  it.each([false, true])('confirms Codex handoff only after owned exit and pipe close (revoke=%s)', async revoked => {
    selectedModel = { ...modelFixture, provider: 'codex', adapter: 'codex-cli' };
    emitHandoff = true;
    codexHandoffQueuedItem = true;
    await withClaim(async (input, goalId) => {
      afterHandoffStop = async () => {
        expect((await ledger()).reservations[0].handoff.state).toBe('requested');
        if (revoked) {
          const goal = (await getPersonaWorkItem(input.personaAttribution!.personaId, goalId))!;
          await savePersonaWorkItem({ ...goal, goal: { ...goal.goal!, state: 'paused' } });
        }
      };
    }, async () => {
      expect(promptCount).toBe(1); // A committed handoff must not start another Codex turn.
      expect(codexFrames.some(frame => frame && typeof frame === 'object' && 'method' in frame &&
        frame.method === 'item/started' && 'params' in frame && frame.params && typeof frame.params === 'object' &&
        'item' in frame.params && frame.params.item && typeof frame.params.item === 'object' && 'id' in frame.params.item &&
        typeof frame.params.item.id === 'string' && frame.params.item.id.startsWith('native-queued-handoff-item-'))).toBe(true);
      expect(codexRegistrations).toHaveLength(1);
      const witness = await codexExitWitnesses[0];
      expect(witness.pipeCloseObservedAtExit).toBe(false);
      // The keeper holds the Original's pipes after it exits. However late a busy
      // PC reports the exit, the close must not be seen before the keeper let go.
      const keeperExitedAt = Number(await fs.readFile(path.join(directory, 'codex-wire.jsonl.keeper-exit'), 'utf8'));
      expect(await codexCloseTimes[0]).toBeGreaterThanOrEqual(keeperExitedAt);
      expect(witness.stateAtExit).not.toBe('released');
      const reservation = (await ledger()).reservations[0];
      expect(reservation.handoff).toMatchObject({ protocol: 'owned-codex-app-server-exit-close-v1',
        state: revoked ? 'requested' : 'confirmed', toolInvocationIds: ['codex-handoff-1'] });
      expect(reservation.state).toBe(revoked ? 'exited' : 'released');
      if (!revoked) expect(reservation.sdkOutcome).toBe('completed');
      expect(reservation.sdkUsage).toBeUndefined();
      const tools = path.join(getWorkspaceDataDir(), 'db', 'native-tool-journal', 'tools', reservation.invocationId);
      const records = await fs.readdir(tools);
      expect(records).toHaveLength(1);
      expect(JSON.parse(await fs.readFile(path.join(tools, records[0]), 'utf8')).state)
        .toBe(revoked ? 'effect-unknown' : 'terminal');
      expect(JSON.parse(await fs.readFile(path.join(directory, 'codex-wire.jsonl.mcp'), 'utf8')))
        .toMatchObject({ callId: 'codex-handoff-1', threadId: 'native_codex_thread' });
    }, revoked ? 'handoff-refusal' : 'handoff');
  }, NATIVE_CASE_CEILING_MS);
  it.each([false, true])('owns a Codex descendant under the root budget and fences parent drift (drift=%s)', async drift => {
    phaseStart = performance.now();
    phase(`Codex descendant test started drift=${drift}`);
    codexAfterResponseBarrier = drift;
    selectedModel = { ...modelFixture, provider: 'codex', adapter: 'codex-cli' };
    let rootConversation: string | undefined, rootRun: string | undefined;
    const events: string[] = [];
    const unsubscribe = executionEventBus.subscribeGlobal(({ event }) => events.push(JSON.stringify(event)));
    try {
      await withClaim(async input => {
        rootConversation = input.conversationId; rootRun = input.runId;
        if (drift) afterPrompt = async () => {
          const reservation = (await ledger()).reservations[0];
          const child = (await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined))!;
          expect(child.parentLogicalRunId).toBe(rootRun);
          await saveCollectionItem('conversations', child.conversationId!, { ...child, parentLogicalRunId: 'foreign_codex_parent' });
        };
      }, async (_personaId, goalId) => {
        expect(codexRegistrations).toHaveLength(1);
        const saved = await ledger(); expect(saved.goalId).toBe(goalId);
        expect(saved.reservations).toHaveLength(1);
        const reservation = saved.reservations[0];
        expect(reservation.owner.conversationId).not.toBe(rootConversation);
        expect(reservation.owner.runId).not.toBe(rootRun);
        expect(reservation.codexBudget).toMatchObject({ scope: 'outer-turn', admittedTurns: 1, maxTurns: 3 });
        const child = (await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined))!;
        expect(child).toMatchObject({ parentConversationId: rootConversation, rootConversationId: rootConversation,
          flowId: 'native_pinned_child', runDepth: 1 });
        if (drift) {
          expect(reservation.state).not.toBe('released'); expect(reservation.sdkUsage).toBeUndefined();
          expect(codexFrames).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'item/completed' })]));
          expect(events.join('\n')).not.toContain('offline codex done');
          expect(JSON.stringify(child.messages)).not.toContain('offline codex done');
        } else {
          expect(child.parentLogicalRunId).toBe(rootRun);
          expect(reservation).toMatchObject({ state: 'released', sdkOutcome: 'completed',
            sdkUsage: { source: 'codex-app-server-turn', outerTurns: 1, inputTokens: 7, outputTokens: 4 } });
        }
      }, drift ? 'child-refusal' : 'child');
    } finally { unsubscribe(); }
  }, NATIVE_CASE_CEILING_MS);
  it('admits a real attached child from the pinned root plan under the root goal and releases only after owned exit and close', async () => {
    let rootConversation: string | undefined;
    let rootRun: string | undefined;
    await withClaim(async input => {
      rootConversation = input.conversationId;
      rootRun = input.runId;
      expect(input.flowDefinition!.executionDependencies!.flows.map(entry => entry.flowId)).toContain('native_pinned_child');
      // A mutable saved child edit cannot revise the already captured round.
      const changed = structuredClone(input.flowDefinition!.executionDependencies!.flows[0].flowSnapshot);
      changed.nodes.find(node => node.data.type === 'process')!.data.properties!.promptTemplate = 'MUTABLE_CHILD_REVISION';
      expect((await flowService.saveFlow(changed)).success).toBe(true);
    }, async (_personaId, goalId) => {
      expect(promptCount).toBe(1);
      expect(JSON.stringify(observedPrompt)).not.toContain('MUTABLE_CHILD_REVISION');
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(children).toHaveLength(1);
      expect(children[0].exitCode).toBe(0);
      const saved = await ledger();
      expect(saved.goalId).toBe(goalId);
      expect(saved.reservations).toHaveLength(1);
      const reservation = saved.reservations[0];
      expect(reservation.owner.conversationId).not.toBe(rootConversation);
      expect(reservation.owner.runId).not.toBe(rootRun);
      expect(reservation).toMatchObject({ state: 'released', sdkOutcome: 'completed',
        sdkUsage: { source: 'claude-sdk-result', inputTokens: 7, outputTokens: 4 }, exit: { code: 0, signal: null } });
      expect(reservation.identity.processBirthMarkerV2).toBeTruthy();
      const child = await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined);
      expect(child).toMatchObject({ parentConversationId: rootConversation, parentLogicalRunId: rootRun,
        rootConversationId: rootConversation, flowId: 'native_pinned_child', runDepth: 1 });
    }, 'child');
  }, NATIVE_CASE_CEILING_MS);
  it('refuses missing, unlisted, and changed descendant plans before the actual child executes', async () => {
    phaseStart = performance.now();
    await withClaim(async input => {
      const child = input.flowDefinition!.executionDependencies!.flows[0].flowSnapshot;
      const common = { authority: subflowExecutionAuthority(input.executionAuthority),
        conversationId: 'unissued_child', runId: 'unissued_child_run',
        nodeId: 'test_core_process', modelId: 'model-test', flowId: child.id };
      await expect(createPersonaNativeOriginalHost(common)).rejects.toThrow('held');
      phase('missing plan refused');
      await expect(createPersonaNativeOriginalHost({ ...common, flowId: 'unlisted_child', flowSnapshot: child })).rejects.toThrow('held');
      phase('unlisted plan refused');
      const changed = structuredClone(child);
      changed.nodes.find(node => node.data.type === 'process')!.data.properties!.promptTemplate = 'forged plan';
      await expect(createPersonaNativeOriginalHost({ ...common, flowSnapshot: changed })).rejects.toThrow('held');
      phase('changed plan refused');
      expect(queryMock).not.toHaveBeenCalled();
    }, async () => {
      expect(promptCount).toBe(1);
      expect((await ledger()).reservations[0].state).toBe('released');
    }, 'child');
  }, NATIVE_CASE_CEILING_MS);
  it('holds an issued descendant when its saved lineage changes before the first prompt', async () => {
    beforePrompt = async () => {
      const reservation = (await ledger()).reservations[0];
      const child = await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined);
      expect(child!.parentLogicalRunId).toBeTruthy();
      await saveCollectionItem('conversations', child!.conversationId!, { ...child!, parentLogicalRunId: 'foreign_parent_run' });
    };
    await withClaim(async () => {}, async () => {
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(children).toHaveLength(1);
      expect(promptCount).toBe(0);
      expect(observedPrompt).toBeUndefined();
      const reservation = (await ledger()).reservations[0];
      expect(reservation.state).not.toBe('released');
      expect(reservation.sdkUsage).toBeUndefined();
      expect(reservation.sdkOutcome).not.toBe('completed');
    }, 'child-refusal');
  }, NATIVE_CASE_CEILING_MS);
  it('discards a descendant SDK result and transcript after its saved parent lineage changes', async () => {
    lateResultFirst = true;
    transcriptText = 'stale-descendant-private-output';
    afterPrompt = async () => {
      const reservation = (await ledger()).reservations[0];
      const child = await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined);
      await saveCollectionItem('conversations', child!.conversationId!, { ...child!, parentLogicalRunId: 'foreign_parent_run' });
    };
    const observed: unknown[] = [];
    const unsubscribe = executionEventBus.subscribeGlobal(({ event }) => observed.push(event));
    try {
      await withClaim(async () => {}, async () => {
        expect(promptCount).toBe(1);
        expect(offeredLateUsage).toMatchObject({ type: 'result', usage: { input_tokens: 7, output_tokens: 4 } });
        const reservation = (await ledger()).reservations[0];
        expect(reservation.state).not.toBe('released');
        expect(reservation.sdkUsage).toBeUndefined();
        const child = await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined);
        expect(JSON.stringify(child!.messages)).not.toContain(transcriptText);
        expect(JSON.stringify(observed)).not.toContain(transcriptText);
      }, 'child-refusal');
    } finally { unsubscribe(); }
  }, NATIVE_CASE_CEILING_MS);
  it('refuses a ledger parent replaced after the last awaited temporary check and preserves the foreign directory', async () => {
    await withClaim(async input => {
      const { invoke, state } = await prepare(input);
      const lstat = fs.lstat.bind(fs);
      let replaced: string | undefined;
      let osRefusal: string | undefined;
      const spy = jest.spyOn(fs, 'lstat').mockImplementation(async (...args: Parameters<typeof fs.lstat>) => {
        const stat = await lstat(...args);
        const filename = String(args[0]);
        if (!replaced && filename.includes('host-ledger') && filename.endsWith('.tmp')) {
          replaced = path.dirname(filename);
          try { await fs.rename(replaced, `${replaced}.displaced`); }
          catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (process.platform === 'win32' && ['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '')) osRefusal = code;
            throw error;
          }
          await fs.mkdir(replaced, { mode: 0o700 });
          await fs.writeFile(path.join(replaced, 'foreign.json'), 'foreign sentinel', { mode: 0o600 });
        }
        return stat;
      });
      try {
        expect((await invoke()).success).toBe(false);
        expect(replaced).toBeDefined();
        expect(queryMock).not.toHaveBeenCalled();
        if (osRefusal) {
          expect(process.platform).toBe('win32');
          expect(['EBUSY', 'EPERM', 'EACCES']).toContain(osRefusal);
          expect(await fs.readdir(replaced!)).toEqual([]);
        } else {
          expect(await fs.readFile(path.join(replaced!, 'foreign.json'), 'utf8')).toBe('foreign sentinel');
          expect(await fs.readdir(replaced!)).toEqual(['foreign.json']);
        }
      } finally { spy.mockRestore(); FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);
  it('discards late SDK transcript and usage after a genuine Persona goal loses authority', async () => {
    transcriptText = 'late-private-persona-transcript';
    lateResultFirst = true;
    const events: string[] = [];
    const unsubscribe = executionEventBus.subscribeGlobal(({ event }) => events.push(JSON.stringify(event)));
    try {
    await withClaim(async (input, goalId) => {
      afterPrompt = async () => {
        expect(promptCount).toBe(1);
        expect((await ledger()).reservations[0].state).toBe('registered');
        const goal = (await getPersonaWorkItem(input.personaAttribution!.personaId, goalId))!;
        await savePersonaWorkItem({ ...goal, goal: { ...goal.goal!, state: 'paused' } });
      };
    }, async () => {
      expect(promptCount).toBe(1);
      const reservation = (await ledger()).reservations[0];
      expect(reservation.state).not.toBe('released');
      expect(reservation.sdkUsage).toBeUndefined();
      expect(offeredLateUsage).toMatchObject({ type: 'result', result: transcriptText,
        usage: { input_tokens: 7, output_tokens: 4 }, total_cost_usd: 0.012 });
      expect(events.join('\n')).not.toContain(transcriptText);
      const saved = await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined);
      expect(saved).toBeDefined();
      expect(JSON.stringify(saved!.messages)).not.toContain(transcriptText);
      const archive = path.join(getWorkspaceDataDir(), 'db', 'model-turns', reservation.owner.conversationId);
      const immutable = JSON.parse(gunzipSync(await fs.readFile(path.join(archive, `${reservation.invocationId}.v2.json.gz`))).toString('utf8'));
      expect(immutable.entry.outcome).toBe('running');
      await expect(fs.access(path.join(archive, `${reservation.invocationId}.outcome.json`))).rejects.toMatchObject({ code: 'ENOENT' });
      const holdId = createHash('sha256').update(JSON.stringify(reservation.owner.conversationId)).digest('hex');
      expect(JSON.parse(await fs.readFile(path.join(getWorkspaceDataDir(), 'db', 'native-tool-journal',
        'holds', `${holdId}.json`), 'utf8'))).toMatchObject({ invocationId: reservation.invocationId });
    }, 'handoff-refusal');
    } finally { unsubscribe(); }
  }, NATIVE_CASE_CEILING_MS);
  it('runs the production Core dispatch through ProcessNode and V2 saved Original to actual child release', async () => {
    await withClaim(async () => {
      beforePrompt = async () => {
        expect(['accepted', 'registered']).toContain((await ledger()).reservations[0].state);
      };
    }, async () => {
      expect(promptCount).toBe(1);
      expect(queryMock).toHaveBeenCalledTimes(1);
      const reservation = (await ledger()).reservations[0];
      expect(reservation).toMatchObject({ state: 'released', exit: { code: 0, signal: null } });
      const original = JSON.parse(await fs.readFile(path.join(getWorkspaceDataDir(), 'db',
        'native-session-origins', `${reservation.invocationId}.json`), 'utf8'));
      expect(original.descriptor.archive.archiveVersion).toBe(2);
      const archiveDir = path.join(getWorkspaceDataDir(), 'db', 'model-turns', reservation.owner.conversationId);
      const immutable = JSON.parse(gunzipSync(await fs.readFile(path.join(archiveDir,
        `${reservation.invocationId}.v2.json.gz`))).toString('utf8'));
      expect(immutable).toMatchObject({ version: 2, entry: { archiveVersion: 2, outcome: 'running' } });
      expect(JSON.parse(await fs.readFile(path.join(archiveDir,
        `${reservation.invocationId}.outcome.json`), 'utf8'))).toMatchObject({
        archiveVersion: 2, dispatchId: reservation.invocationId, outcome: 'completed' });
    }, 'no-handoff');
  }, NATIVE_CASE_CEILING_MS);

  it('releases a Claude Original whose leftover helper keeps the output pipes open after it exits (#1675)', async () => {
    const holderDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-pipe-holder-'));
    pipeHolderPidFile = path.join(holderDir, 'pid');
    try {
      await withClaim(async () => undefined, async () => {
        phase('claim settled');
        const reservation = (await ledger()).reservations[0];
        // Released is what admits the next turn of this conversation.
        expect(reservation).toMatchObject({ state: 'released', exit: { code: 0, signal: null } });
        await expect(childCloses[0]).resolves.toBeUndefined();
      }, 'no-handoff');
    } finally {
      const holder = Number(await fs.readFile(pipeHolderPidFile, 'utf8').catch(() => ''));
      if (holder) try { process.kill(holder); } catch { /* already ended by the bounded settle */ }
      await fs.rm(holderDir, { recursive: true, force: true });
    }
  }, NATIVE_CASE_CEILING_MS);

  it('routes an ordinary Core handoff only after the original owned SDK child exits and its pipes close', async () => {
    emitHandoff = true;
    afterHandoffStop = async () => {
      const child = children[0];
      if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
      expect(child.stdout.readableEnded).toBe(false);
      const reservation = (await ledger()).reservations[0];
      expect(reservation.state).not.toBe('released');
      expect(reservation.handoff.state).toBe('requested');
      const folder = path.join(getWorkspaceDataDir(), 'db', 'native-tool-journal', 'tools', reservation.invocationId);
      const [file] = await fs.readdir(folder);
      expect(JSON.parse(await fs.readFile(path.join(folder, file), 'utf8')).state).toBe('effect-unknown');
    };
    await withClaim(async () => undefined, async () => {
      expect(promptCount).toBe(1);
      expect(queryMock).toHaveBeenCalledTimes(1);
      const reservation = (await ledger()).reservations[0];
      expect(reservation).toMatchObject({ state: 'released', exit: { code: 0, signal: null },
        sdkOutcome: 'completed', handoff: { protocol: 'owned-claude-exit-close-v1',
          state: 'confirmed', toolInvocationIds: ['handoff-fixture-1'] } });
      const tools = path.join(getWorkspaceDataDir(), 'db', 'native-tool-journal', 'tools', reservation.invocationId);
      const records = await fs.readdir(tools);
      expect(records).toHaveLength(1);
      expect(JSON.parse(await fs.readFile(path.join(tools, records[0]), 'utf8')))
        .toMatchObject({ state: 'terminal', result: { kind: 'handoff' } });
      const saved = await loadCollectionItem<SharedState | undefined>('conversations', reservation.owner.conversationId, undefined);
      expect(saved).toBeDefined();
      expect(JSON.stringify(saved!.messages)).not.toContain('late-sdk-mutation');
    }, 'handoff');
  }, NATIVE_CASE_CEILING_MS);

  it('retains unresolved handoff and Original holds when the goal is revoked before process-close confirmation', async () => {
    emitHandoff = true;
    await withClaim(async (input, goalId) => {
      afterHandoffStop = async () => {
        const goal = (await getPersonaWorkItem(input.personaAttribution!.personaId, goalId))!;
        await savePersonaWorkItem({ ...goal, goal: { ...goal.goal!, state: 'paused' } });
      };
    }, async () => {
      const reservation = (await ledger()).reservations[0];
      expect(reservation.state).not.toBe('released');
      expect(reservation.handoff.state).toBe('requested');
      const tools = path.join(getWorkspaceDataDir(), 'db', 'native-tool-journal', 'tools', reservation.invocationId);
      const records = await fs.readdir(tools);
      expect(JSON.parse(await fs.readFile(path.join(tools, records[0]), 'utf8')).state).toBe('effect-unknown');
      const holdId = createHash('sha256').update(JSON.stringify(reservation.owner.conversationId)).digest('hex');
      expect(JSON.parse(await fs.readFile(path.join(getWorkspaceDataDir(), 'db', 'native-tool-journal',
        'holds', `${holdId}.json`), 'utf8'))).toMatchObject({ invocationId: reservation.invocationId });
    }, 'handoff-refusal');
  }, NATIVE_CASE_CEILING_MS);


  it('does not recover private Source readers from serialized or caller-owned hosts', () => {
    for (const value of [{}, { readOrigin: async () => ({}) }, JSON.parse('{"identity":{"pid":1}}')]) {
      expect(() => nativeOriginalSourceReader(value)).toThrow('held');
    }
  });

  it.each(['codex', 'claude'] as const)('retains the exact %s Original child and rereads durable terminal evidence', async adapter => {
    if (adapter === 'codex') selectCodex();
    await withClaim(async input => {
      let original!: NativeInvocationSession;
      const prepared = await prepare(input, async value => {
        original = value;
        const source = nativeOriginalSourceReader(prepared.host.process);
        const descriptor = value.descriptor;
        expect(await source.readOrigin(descriptor.receipt.invocationId)).toEqual(descriptor);
        expect((await source.readPayload(descriptor.payloadRef)).invocationId).toBe(descriptor.receipt.invocationId);
        await expect(source.readPayload({ ...descriptor.payloadRef, sha256: '0'.repeat(64) })).rejects.toThrow('held');
        await expect(source.readOrigin('foreign-original')).rejects.toThrow('held');
        expect(await source.assertPublishable({ session: value, descriptor,
          invocationId: descriptor.receipt.invocationId, stage: 'grant', signal: input.executionAuthority!.signal,
          deadlineAt: Date.now() + 120000, actor: descriptor.lineage })).toBe(true);
      });
      const source = nativeOriginalSourceReader(prepared.host.process);
      jest.isolateModules(() => {
        const isolated = require('@/backend/execution/flow/handlers/nativeOriginalHost') as typeof import('@/backend/execution/flow/handlers/nativeOriginalHost');
        expect(isolated.nativeOriginalSourceReader(prepared.host.process)).toBe(source);
        expect(() => isolated.nativeOriginalSourceReader({ ...prepared.host.process })).toThrow('held');
      });
      const hostGeneration = Object.freeze({ nonce: 'offline-controller-generation' });
      let handle!: object;
      let owner!: Record<string, unknown>;
      let expected!: Parameters<typeof source.readTerminal>[1];
      afterPrompt = async () => {
        const descriptor = original.descriptor;
        owner = { invocationId: descriptor.receipt.invocationId, workerId: descriptor.lineage.workerId,
          goalId: descriptor.lineage.goalId, fleetRunId: descriptor.lineage.fleetRunId,
          rootConversationId: descriptor.lineage.rootConversationId, workspace: descriptor.lineage.workspace,
          conversationId: descriptor.receipt.owner.conversationId, logicalRunId: descriptor.receipt.owner.runId,
          nodeId: descriptor.receipt.owner.nodeId,
          generation: `source-${nativeDigest([descriptor.lineage.installationId, descriptor.receipt.owner.leaseEpoch])}` };
        expected = { expectedOwner: descriptor.receipt.owner, expectedLineageDigest: descriptor.lineage.digest,
          expectedDescriptorDigest: nativeDigest(descriptor), expectedWorkspace: descriptor.lineage.workspace };
        await expect(source.retainLive(original, { ...owner, workerId: 'foreign-worker' }, hostGeneration)).rejects.toThrow('held');
        handle = (await source.retainLive(original, owner, hostGeneration)).handle;
        expect(await source.probeLive(handle, { ...owner }, hostGeneration)).toBe(handle);
        expect(await source.probeLive(JSON.parse(JSON.stringify(handle)), owner, hostGeneration)).toBeNull();
        expect(await source.probeLive(handle, { ...owner, nodeId: 'foreign-node' }, hostGeneration)).toBeNull();
        expect(await source.probeLive(handle, owner, { ...hostGeneration })).toBeNull();
        await expect(source.retainLive(original, owner, { ...hostGeneration })).rejects.toThrow('held');
        await expect(source.readTerminal(descriptor.receipt.invocationId, expected)).rejects.toThrow('held');
      };
      try {
        expect((await prepared.invoke()).success).toBe(true);
        expect(handle).toBeDefined();
        expect(await source.probeLive(handle, owner, hostGeneration)).toBeNull();
        expect(await source.readTerminal(original.descriptor.receipt.invocationId, expected))
          .toMatchObject({ receipt: { state: 'terminal', outcome: 'completed' }, holdAbsent: true,
            effectsResolved: true, cancelResolved: true });
        await expect(source.readTerminal(original.descriptor.receipt.invocationId,
          { ...expected, expectedWorkspace: 'foreign-workspace' })).rejects.toThrow('held');
      } finally { FlowExecutor.conversationStates.delete(prepared.state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('keeps a cancelled Codex Original held instead of inferring terminal from process teardown', async () => {
    selectCodex();
    await withClaim(async input => {
      let original!: NativeInvocationSession;
      const prepared = await prepare(input, async value => { original = value; });
      const source = nativeOriginalSourceReader(prepared.host.process);
      afterPrompt = async () => { original.cancel(); };
      try {
        expect((await prepared.invoke()).success).toBe(false);
        const descriptor = original.descriptor;
        expect((await ledger()).reservations[0].state).not.toBe('released');
        await expect(source.readTerminal(descriptor.receipt.invocationId, {
          expectedOwner: descriptor.receipt.owner, expectedLineageDigest: descriptor.lineage.digest,
          expectedDescriptorDigest: nativeDigest(descriptor), expectedWorkspace: descriptor.lineage.workspace,
        })).rejects.toThrow();
      } finally { FlowExecutor.conversationStates.delete(prepared.state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);
  it('durably binds acceptance and bounded turn reservation; waits for actual exit/close before release', async () => {
    await withClaim(async input => {
      const { host, invoke, state } = await prepare(input);
      try {
        beforePrompt = async () => {
          expect(promptCount).toBe(0);
          const reservation = (await ledger()).reservations[0];
          expect(['accepted', 'registered']).toContain(reservation.state);
          expect(reservation).toMatchObject({ modelId: 'model-test', maxTurns: 3 });
        };
        expect((await invoke()).success).toBe(true);
        expect(promptCount).toBe(1);
        const reservation = (await ledger()).reservations[0];
        expect(reservation).toMatchObject({ state: 'released', exit: { code: 0, signal: null },
          sdkUsage: { source: 'claude-sdk-result', numTurns: 1, inputTokens: 7, outputTokens: 4, totalCostUsd: 0.012 } });
        expect(reservation.identity.processBirthMarkerV2).toMatch(/-v2:/);
        expect(JSON.stringify(reservation)).not.toContain('offline-fixture-token');
        await expect(host.process.register({} as never)).rejects.toThrow('registration');
        // Same original input/attempt cannot be replayed even after completion.
        const fresh = await prepare(input);
        expect((await fresh.invoke()).success).toBe(false);
        expect(queryMock).toHaveBeenCalledTimes(1);
      } finally { FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('rejects caller lookalikes and parent/model drift without issuing an SDK child', async () => {
    expect(await createPersonaNativeOriginalHost({ authority: { signal: new AbortController().signal,
      assertCurrent: async () => {}, commitWhileCurrent: async task => task() }, modelId: 'model-test' })).toBeUndefined();
    await withClaim(async input => {
      const { node, state } = await prepare(input);
      try {
        await expect(createPersonaNativeOriginalHost({ authority: { signal: new AbortController().signal,
          assertCurrent: async () => {}, commitWhileCurrent: async task => task() }, modelId: 'model-test',
          personaAttribution: input.personaAttribution })).rejects.toThrow('held');
        for (const drift of [{ conversationId: 'foreign' }, { runId: 'foreign' }, { modelId: 'foreign' }, { nodeId: 'foreign' },
          { conversationId: 'child-conversation', authority: subflowExecutionAuthority(input.executionAuthority) }]) {
          await expect(createPersonaNativeOriginalHost({ authority: input.executionAuthority,
            conversationId: input.conversationId, runId: input.runId, nodeId: node.id, modelId: 'model-test', ...drift })).rejects.toThrow('held');
        }
        expect(queryMock).not.toHaveBeenCalled();
      } finally { FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('retains durable reservation and denies prompt when goal authority is revoked during registration', async () => {
    await withClaim(async (input, goalId) => {
      const { invoke, state } = await prepare(input);
      try {
        beforePrompt = async () => {
          await input.executionAuthority!.commitWhileCurrent!(async () => {
            const root = (await getPersonaWorkItem(input.personaAttribution!.personaId, goalId))!;
            await savePersonaWorkItem({ ...root, goal: { ...root.goal!, state: 'paused' }, updatedAt: Date.now() });
          });
        };
        expect(await invoke()).toMatchObject({ success: false, error: { code: 'flow_execution_authority_lost' } });
        expect(promptCount).toBe(0);
        expect((await ledger()).reservations[0].state).not.toBe('released');
      } finally { FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it.each(['claude-cli', 'codex-cli'] as const)('rejects changed %s model budget before child launch', async adapter => {
    selectedModel = { ...modelFixture, adapter, ...(adapter === 'codex-cli' ? { provider: 'codex' } : {}) };
    await withClaim(async input => {
      const { invoke, state } = await prepare(input);
      try {
        selectedModel = { ...selectedModel, maxTurns: 4 };
        expect((await invoke()).success).toBe(false);
        expect(queryMock).not.toHaveBeenCalled();
        expect(codexRegistrations).toHaveLength(0);
        expect((await ledger()).reservations[0].state).toBe('accepted');
      } finally { FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('denies first prompt after a real child exits during asynchronous registration', async () => {
    await withClaim(async input => {
      const { invoke, state } = await prepare(input);
      try {
        beforePrompt = async () => {
          const child = children[0];
          const exit = new Promise<void>(resolve => child.once('exit', () => resolve()));
          child.stdin.end();
          await exit;
        };
        expect((await invoke()).success).toBe(false);
        expect(promptCount).toBe(0);
        expect(children[0].exitCode).toBe(0);
        expect((await ledger()).reservations[0].state).not.toBe('released');
      } finally { FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('retains refused reservation across a new dispatcher / goal round instead of issuing a successor', async () => {
    await withClaim(async input => {
      const { invoke, state } = await prepare(input);
      try {
        selectedModel = { ...modelFixture, maxTurns: 4 };
        expect((await invoke()).success).toBe(false);
        expect((await ledger()).reservations[0].state).toBe('accepted');
      } finally { FlowExecutor.conversationStates.delete(state.conversationId!); }
    }, async (personaId, goalId) => {
      selectedModel = { ...modelFixture };
      const dispatchId = personaFlowDispatchId(personaId, 'native-host-next-round');
      const root = (await getPersonaWorkItem(personaId, goalId))!;
      await savePersonaWorkItem({ ...root, status: 'open', goal: { ...root.goal!, state: 'active', rounds: 2,
        pendingTaskId: goalId, pendingDispatchId: dispatchId, pendingAttemptKey: 'native-host-next-round',
        pendingPrompt: 'offline successor', pendingPriority: 'normal' }, updatedAt: Date.now() });
      const runFlow = jest.fn(async input => ({ status: 'completed', conversationId: input.conversationId!,
        runId: input.runId!, outputText: 'unexpected', messages: [], sharedState: {} as SharedState } satisfies FlowRunResult));
      const restarted = new PersonaFlowDispatcher({ dependencies: { runFlow } });
      try {
        await restarted.submit({ personaId, idempotencyKey: 'native-host-next-round', kind: 'assignment',
          source: { kind: 'assignment', sourceId: goalId }, flowInput: { source: 'internal', prompt: 'offline successor' } }, { startPump: false });
        await restarted.pump(personaId);
        expect(runFlow).not.toHaveBeenCalled();
        expect(queryMock).not.toHaveBeenCalled();
        expect((await ledger()).reservations[0].state).toBe('accepted');
      } finally { await restarted.quiesce(personaId); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('rejects a destination hardlink replacement during atomic reservation without changing the external sentinel', async () => {
    await withClaim(async input => {
      const { invoke, state } = await prepare(input);
      const sentinel = path.join(directory, 'external-sentinel.json');
      await fs.writeFile(sentinel, '{"external":"unchanged"}');
      const open = fs.open.bind(fs);
      let replaced = false;
      const spy = jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        const handle = await open(...args);
        const target = String(args[0]);
        if (target.includes('host-ledger') && target.endsWith('.tmp')) {
          const sync = handle.sync.bind(handle);
          handle.sync = async () => {
            await sync();
            const ledgerTarget = target.slice(0, target.lastIndexOf('.json') + 5);
            await fs.link(sentinel, ledgerTarget);
            replaced = true;
          };
        }
        return handle;
      });
      try {
        expect((await invoke()).success).toBe(false);
        expect(replaced).toBe(true);
        expect(queryMock).not.toHaveBeenCalled();
        expect(await fs.readFile(sentinel, 'utf8')).toBe('{"external":"unchanged"}');
        const folder = path.join(getWorkspaceDataDir(), 'db', 'native-session-origins', 'host-ledger');
        expect((await fs.readdir(folder)).filter(file => file.endsWith('.tmp'))).toEqual([]);
      } finally { spy.mockRestore(); FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('bounds persisted reservation history and holds an oversized ledger before another child launch', async () => {
    await withClaim(async input => {
      const { invoke, state } = await prepare(input);
      try {
        expect((await invoke()).success).toBe(true);
        const folder = path.join(getWorkspaceDataDir(), 'db', 'native-session-origins', 'host-ledger');
        const target = path.join(folder, (await fs.readdir(folder)).find(file => file.endsWith('.json'))!);
        const oversized = await ledger();
        oversized.reservations = Array.from({ length: 257 }, (_, index) => ({ ...oversized.reservations[0], invocationId: `history-${index}` }));
        await fs.writeFile(target, JSON.stringify(oversized));
        const fresh = await prepare(input);
        expect((await fresh.invoke()).success).toBe(false);
        expect(queryMock).toHaveBeenCalledTimes(1);
      } finally { FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('rechecks actual ledger lock ownership after the last awaited temp check and removes only its own refused temp', async () => {
    await withClaim(async input => {
      const { invoke, state } = await prepare(input);
      const lstat = fs.lstat.bind(fs);
      let revoked = false;
      const spy = jest.spyOn(fs, 'lstat').mockImplementation(async (...args: Parameters<typeof fs.lstat>) => {
        const stat = await lstat(...args);
        if (!revoked && String(args[0]).includes('host-ledger') && String(args[0]).endsWith('.tmp')) {
          const root = path.join(getWorkspaceDataDir(), 'db', '.runtime-locks', 'enduring-agents');
          const owned = (await fs.readdir(root)).find(file => file.startsWith('.native-original-') && file.endsWith('.lock'))!;
          await fs.unlink(path.join(root, owned));
          revoked = true;
        }
        return stat;
      });
      try {
        expect((await invoke()).success).toBe(false);
        expect(revoked).toBe(true);
        expect(queryMock).not.toHaveBeenCalled();
        const folder = path.join(getWorkspaceDataDir(), 'db', 'native-session-origins', 'host-ledger');
        expect(await fs.readdir(folder)).toEqual([]);
      } finally { spy.mockRestore(); FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);

  it('refuses late goal revocation and preserves a foreign replacement of the checked temporary path', async () => {
    await withClaim(async (input, goalId) => {
      const { invoke, state } = await prepare(input);
      const lstat = fs.lstat.bind(fs);
      let foreignPath: string | undefined;
      const spy = jest.spyOn(fs, 'lstat').mockImplementation(async (...args: Parameters<typeof fs.lstat>) => {
        const stat = await lstat(...args);
        const target = String(args[0]);
        if (!foreignPath && target.includes('host-ledger') && target.endsWith('.tmp')) {
          foreignPath = target;
          await fs.rename(target, `${target}.displaced`);
          await fs.writeFile(target, 'foreign replacement');
          const root = (await getPersonaWorkItem(input.personaAttribution!.personaId, goalId))!;
          await savePersonaWorkItem({ ...root, goal: { ...root.goal!, state: 'paused' }, updatedAt: Date.now() });
        }
        return stat;
      });
      try {
        expect((await invoke()).success).toBe(false);
        expect(foreignPath).toBeDefined();
        expect(queryMock).not.toHaveBeenCalled();
        expect(await fs.readFile(foreignPath!, 'utf8')).toBe('foreign replacement');
        const folder = path.join(getWorkspaceDataDir(), 'db', 'native-session-origins', 'host-ledger');
        expect((await fs.readdir(folder)).filter(file => file.endsWith('.json'))).toEqual([]);
      } finally { spy.mockRestore(); FlowExecutor.conversationStates.delete(state.conversationId!); }
    });
  }, NATIVE_CASE_CEILING_MS);
});
