/**
 * Everyday combinations in work that goes on for days: goals, helper agents,
 * Ultracode workflows, long tool calls and pauses, provider limits and sleep,
 * multi-fold compaction and 3,000-message chats, second windows, restarts and
 * workspaces — against the real FLUJO server, real routes, real runs and real
 * files. Only the AI is played.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { chatsThatAsk, doesSomethingGoOn } from '@/frontend/chat/goesOn';
import { createChatStore } from '@/frontend/chat/store';
import { filesOf, textOf } from '@/frontend/chat/talk/messageContent';
import { chatService } from '@/frontend/services/chat';
import { workflowService } from '@/frontend/services/workflows';
import type { FileReference } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { StorageKey } from '@/shared/types/storage';
import { summarizeTokenMeter } from '@/shared/utils/tokenUsage';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

let flujo: RealChatServer;
let chat: string;
let chats = 0;

function registerLongWorkTools() {
  flujo.part<typeof import('@/backend/execution/flow/ultracode/ultracodeTools')>(
    'backend/execution/flow/ultracode/ultracodeTools',
  ).registerUltracodeToolSets();
}

async function runStartupSweeps(full = true) {
  registerLongWorkTools();
  const { listKnownWorkspaceNames, runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
  const workspaces = await listKnownWorkspaceNames();
  await flujo.part<typeof import('@/backend/services/subflowTasks')>('backend/services/subflowTasks').reconcileOrphanedTasks();
  for (const ws of workspaces) {
    await runWithWorkspace(ws, async () => {
      await flujo.part<typeof import('@/backend/services/pendingInputs/goOnAfterRestart')>(
        'backend/services/pendingInputs/goOnAfterRestart',
      ).goOnAfterRestart({ full });
      await flujo.part<typeof import('@/backend/services/humanTasks/humanTaskSweep')>(
        'backend/services/humanTasks/humanTaskSweep',
      ).sweepHumanTasks(new Date(), { full });
      await flujo.part<typeof import('@/backend/services/chatGoals/chatGoalRuntime')>(
        'backend/services/chatGoals/chatGoalRuntime',
      ).sweepChatGoals();
      await flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowEngine')>(
        'backend/execution/flow/ultracode/workflowEngine',
      ).resumeInterruptedWorkflowRuns();
    });
  }
}

async function restartFlujo(meanwhile?: () => Promise<void>) {
  await flujo.restart(meanwhile);
  await runStartupSweeps(true);
}

const upload = async (name: string, content: string | Buffer<ArrayBuffer>, type = 'text/plain'): Promise<FileReference> => {
  const id = randomUUID();
  const response = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, { method: 'PUT', body: content });
  expect(response.status).toBe(200);
  return response.json() as Promise<FileReference>;
};

const open = (id = chat) => flujo.api().openChat(id, { limit: 1_000 });

function lastAiHeard(): string {
  const raw = flujo.ai.told.at(-1) ?? '';
  try {
    const messages = JSON.parse(raw) as Array<{ content?: unknown }>;
    return messages.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
  } catch {
    return raw;
  }
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), {
      location: new URL('http://localhost'),
      matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    }),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { lang: 'en' } }),
    requestAnimationFrame: setTimeout,
    cancelAnimationFrame: clearTimeout,
  });
  flujo = await RealChatServer.start();
  registerLongWorkTools();
});

afterAll(() => flujo.close());

beforeEach(() => {
  chat = `long-${chats += 1}`;
});

afterEach(async () => {
  jest.restoreAllMocks();
  flujo.part<typeof import('@/backend/execution/flow/agentCapacityNow')>(
    'backend/execution/flow/agentCapacityNow',
  ).setAgentCapacitySettings({});
  await flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowEngine')>(
    'backend/execution/flow/ultracode/workflowEngine',
  ).stopWorkflowsOfChat(chat).catch(() => undefined);
  flujo.ai.finishAll();
  await flujo.rest();
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.SPEECH_SETTINGS, {});
});

interface EverydayRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: EverydayRow[] = [
  {
    what: 'corrects an early message, answers again, goes back with Undo, and deletes/restores from Trash in a chat working toward a goal',
    state: 'chat with an active goal and an attached file between and during goal rounds across restart',
    run: async () => {
      const tag = `goal-edit-${chats}`;
      const specFile = await upload(`plan-${tag}.txt`, `PlanPayload_${tag}`, 'text/plain');

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'g1',
        text: `Build feature ${tag}`,
        when: 'now',
        files: [specFile],
        setup: realSetup,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout(`Build feature ${tag}`), { waitingFor: 'turn 1 to reach AI' });
      expect(lastAiHeard()).toContain(`PlanPayload_${tag}`);
      await chatService.setChatGoal(chat, `All tests pass for ${tag}`);

      // Turn 1 finishes -> goal check is scheduled (1s delay before round 1 starts) and goal is 'active'
      await flujo.ai.goOn(`Build feature ${tag}`, 'Wrote initial tests.');
      await waitUntil(async () => (await open(chat)).row.status === 'completed', { waitingFor: 'turn 1 completed' });
      expect((await flujo.api().goal(chat))?.state).toBe('active');

      // Right here, between goal rounds, person corrects message g1!
      const editedChat = `${chat}-v2`;
      const g1Msg = (await open(chat)).messages.find(m => m.id === 'g1')!;
      await flujo.api().correctMessage(chat, 'g1', editedChat);

      // The old replaced version must NOT stay active or fire background goal turns!
      expect((await flujo.api().goal(chat))?.state).toBe('paused');

      // And the new version keeps the goal and continues working toward it once the corrected message is answered!
      expect(await flujo.api().goal(editedChat)).toMatchObject({ text: `All tests pass for ${tag}` });
      await flujo.api().sendMessage(editedChat, {
        clientId: 'g1-v2',
        text: `Build feature ${tag} with edge cases`,
        when: 'now',
        files: filesOf(g1Msg),
      });
      await waitUntil(() => flujo.ai.isThinkingAbout(`Build feature ${tag} with edge cases`), { waitingFor: 'corrected turn to reach AI' });
      expect(lastAiHeard()).toContain(`PlanPayload_${tag}`);
      await flujo.ai.goOn(`Build feature ${tag} with edge cases`, 'Added edge case tests.');

      // Goal round 1 starts automatically on editedChat (and NEVER on old `chat`)!
      await waitUntil(() => flujo.ai.isThinkingAbout(`All tests pass for ${tag}`), { waitingFor: 'goal round on editedChat' });
      expect((await open(chat)).messages.filter(m => m.goalTurn)).toHaveLength(0);

      // Answer goal round 1 without achieving yet, then click "Answer again" on g1-v2!
      await flujo.ai.goOn(`All tests pass for ${tag}`, 'Ran suite; 1 failure left.');
      await waitUntil(async () => (await open(editedChat)).row.status === 'completed', { waitingFor: 'goal round 1 completed' });

      const againChat = `${chat}-v3`;
      const v2Msg = (await open(editedChat)).messages.find(m => m.id === 'g1-v2')!;
      await flujo.api().correctMessage(editedChat, 'g1-v2', againChat, true);
      expect((await flujo.api().goal(editedChat))?.state).toBe('paused');
      expect(await flujo.api().goal(againChat)).toMatchObject({ text: `All tests pass for ${tag}` });

      await flujo.api().sendMessage(againChat, {
        clientId: 'g1-v3',
        text: textOf(v2Msg),
        when: 'now',
        files: filesOf(v2Msg),
      });
      await flujo.ai.goOn(`Build feature ${tag} with edge cases`, 'Fixed implementation.');
      await waitUntil(() => flujo.ai.isThinkingAbout(`All tests pass for ${tag}`), { waitingFor: 'goal round on againChat' });
      await flujo.ai.goOn(`All tests pass for ${tag}`, [{ name: 'list_mcp_resources', args: {} }]);
      await flujo.ai.goOn(`All tests pass for ${tag}`, 'Checked suite.');
      await waitUntil(async () => (await open(againChat)).row.status === 'completed', { waitingFor: 'goal round on againChat done' });

      // Now between goal rounds on againChat, person clicks Go back to g1-v3:
      // No background goal turn may hijack the reverted chat or break Undo!
      const preview = await flujo.api().previewGoBack(againChat, 'g1-v3');
      const opId = randomUUID();
      await flujo.api().goBack(againChat, 'g1-v3', preview.previewId, 'chat-only', opId);
      await flujo.part<typeof import('@/backend/services/chatGoals/chatGoalRuntime')>(
        'backend/services/chatGoals/chatGoalRuntime',
      ).sweepChatGoals(Date.now() + 120_000);
      expect((await open(againChat)).messages.filter(m => m.role !== 'system')).toHaveLength(0);

      // Undo Go back restores messages AND active goal!
      await flujo.api().undoGoBack(againChat, opId);
      expect((await open(againChat)).messages.some(m => m.id === 'g1-v3')).toBe(true);
      await waitUntil(() => flujo.ai.isThinkingAbout(`All tests pass for ${tag}`), { waitingFor: 'goal resumed after undoGoBack' });
      await flujo.ai.goOn(`All tests pass for ${tag}`, [{ name: 'list_mcp_resources', args: {} }]);
      await flujo.ai.goOn(`All tests pass for ${tag}`, 'One flaky test left.');
      await waitUntil(async () => (await open(againChat)).row.status === 'completed', { waitingFor: 'turn before trash done' });

      // Deleting the chat between goal rounds to Trash stops its goal while in Trash, and restoring from Trash resumes it!
      await flujo.api().deleteChats([againChat]);
      await flujo.rest();
      await flujo.part<typeof import('@/backend/services/chatGoals/chatGoalRuntime')>(
        'backend/services/chatGoals/chatGoalRuntime',
      ).sweepChatGoals(Date.now() + 120_000);
      expect(flujo.ai.isThinkingAbout(`All tests pass for ${tag}`)).toBe(false);

      await flujo.api().restoreChats([againChat]);
      await waitUntil(() => flujo.ai.isThinkingAbout(`All tests pass for ${tag}`), { waitingFor: 'goal resumed after restoreChats' });
      await flujo.ai.goOn(`All tests pass for ${tag}`, 'All green!\nGOAL ACHIEVED');
      flujo.ai.thinks = false;
      await flujo.rest();
      await waitUntil(async () => (await flujo.api().goal(againChat))?.state === 'achieved', { waitingFor: 'goal achieved' });

      await restartFlujo();
      expect((await flujo.api().goal(againChat))?.state).toBe('achieved');
      expect((await open(chat)).messages.filter(m => m.goalTurn)).toHaveLength(0);
    },
  },
  {
    what: 'stops a chat or deletes and restores it while a background workflow runs, and keeps /ultracode on across corrections and branches',
    state: 'chat with /ultracode on and a multi-helper workflow running after the launching turn ended',
    run: async () => {
      const tag = `uc-${chats}`;
      await flujo.api().sendMessage(chat, { clientId: 'u1', text: `setup ${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();

      // Person enables /ultracode on for this chat
      expect(await workflowService.setChatUltracode(chat, 'on')).toBe('on');
      expect(await workflowService.getChatUltracode(chat)).toBe('on');

      // Branching into a new chat and correcting u1 must both preserve /ultracode on!
      const branchId = `${chat}-branch`;
      await flujo.api().branchChat(chat, 'u1', branchId);
      expect(await workflowService.getChatUltracode(branchId)).toBe('on');

      const editedId = `${chat}-edit`;
      await flujo.api().correctMessage(chat, 'u1', editedId);
      expect(await workflowService.getChatUltracode(editedId)).toBe('on');

      // Agent in branchId starts a background 2-stage workflow and ends its own turn while the workflow runs
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(branchId, { clientId: 'u2', text: `start workflow ${tag}`, when: 'now' });
      await flujo.ai.goOn(`start workflow ${tag}`, [{
        name: 'run_workflow',
        args: {
          script: `export const meta = { name: 'Night Sweep ${tag}', phases: [{ title: 'One' }, { title: 'Two' }] };
phase('One');
const a = await agent('wf-step-one-${tag}', { label: 'First', phase: 'One' });
phase('Two');
const b = await agent('wf-step-two-${tag}', { label: 'Second', phase: 'Two' });
return { a, b };`,
        },
      }]);
      await waitUntil(() => flujo.ai.isThinkingAbout(`wf-step-one-${tag}`), { waitingFor: 'workflow helper 1 running' });
      // Parent agent finishes its turn while the workflow runs in the background
      await flujo.ai.goOn(`start workflow ${tag}`, 'Started Night Sweep in the background.');
      await waitUntil(async () => (await open(branchId)).row.status === 'completed', { waitingFor: 'parent turn finished' });

      const runsBefore = await workflowService.listRuns(branchId);
      expect(runsBefore).toHaveLength(1);
      const runId = runsBefore[0]!.runId;
      expect(runsBefore[0]!.status).toBe('running');

      // Person presses Stop on the chat -> stops the background workflow too!
      await flujo.api().stopChat(branchId, { messages: [] });
      await waitUntil(async () => (await workflowService.listRuns(branchId))[0]?.status === 'stopped', {
        waitingFor: 'chat Stop to stop background workflow',
      });
      await waitUntil(() => !flujo.ai.isThinkingAbout(`wf-step-one-${tag}`), { waitingFor: 'the stopped helper to hang up' });
      expect(flujo.ai.isThinkingAbout(`wf-step-two-${tag}`)).toBe(false);

      // Person clicks Continue on the workflow -> helper 1 completes, helper 2 starts!
      await workflowService.act(branchId, runId, 'continue');
      await waitUntil(() => flujo.ai.isThinkingAbout(`wf-step-one-${tag}`), { timeoutMs: 15_000, waitingFor: 'helper 1 restarted on continue' });
      await flujo.ai.goOn(`wf-step-one-${tag}`, 'alpha-done');
      await waitUntil(() => flujo.ai.isThinkingAbout(`wf-step-two-${tag}`), { timeoutMs: 15_000, waitingFor: 'helper 2 started' });
      const callsToStepOne = flujo.ai.told.filter(t => t.includes(`wf-step-one-${tag}`)).length;

      // Deleting the chat to Trash while helper 2 runs stops the workflow, and restoring from Trash resumes it and replays helper 1!
      await flujo.api().deleteChats([branchId]);
      await flujo.rest();
      expect(flujo.ai.isThinkingAbout(`wf-step-two-${tag}`)).toBe(false);

      await flujo.api().restoreChats([branchId]);
      await waitUntil(() => flujo.ai.isThinkingAbout(`wf-step-two-${tag}`), { timeoutMs: 15_000, waitingFor: 'helper 2 resumed after restore from Trash' });
      expect(flujo.ai.told.filter(t => t.includes(`wf-step-one-${tag}`)).length).toBe(callsToStepOne);
      await flujo.ai.goOn(`wf-step-two-${tag}`, 'beta-done');

      await waitUntil(() => flujo.ai.isThinkingAbout('alpha-done'), { timeoutMs: 15_000, waitingFor: 'workflow result delivered to chat' });
      await flujo.ai.goOn('alpha-done', 'All workflow phases done.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await restartFlujo();
      expect(await workflowService.getChatUltracode(branchId)).toBe('on');
      const finalRuns = await workflowService.listRuns(branchId);
      expect(finalRuns[0]).toMatchObject({ status: 'completed', result: { a: 'alpha-done', b: 'beta-done' } });
    },
  },
  {
    what: 'stops one helper from Details and presses Go on for interrupted, stopped, and detached background helpers',
    state: 'parent agent with subflow and detached background helpers across restart and manual stop',
    run: async () => {
      const tag = `hlp-go-${chats}`;
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const parentFlowId = `parent-helpers-${chats}`;
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
        ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
      await flowService.saveFlow({
        id: parentFlowId,
        name: `Coordinator ${tag}`,
        nodes: [
          mkNode('start', 'start'),
          mkNode('sub', 'subflow', {
            name: 'Worker',
            subflowId: 'agent',
            spawnBriefs: [`job-A-${tag}`, `job-B-${tag}`],
            errorStrategy: 'fail-fast',
          }),
          mkNode('sum', 'process', { boundModel: 'played', promptTemplate: 'Summarize workers.' }),
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'sub', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'sub', target: 'sum', data: { edgeType: 'standard' } },
        ],
      } as unknown as Flow);

      // 1. Restart with goOnAfterRestart: false -> helpers become 'interrupted' (manualActionRequired: true);
      // clicking "Go on" on each helper completes them and resumes the Coordinator to its summary step!
      await flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend').saveItem(
        StorageKey.SPEECH_SETTINGS,
        { goOnAfterRestart: false },
      );

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'h1',
        text: `coordinate ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'agent', id: parentFlowId, name: `Coordinator ${tag}` }, apps: [], level: 'never' },
      });
      await waitUntil(async () => (await flujo.api().helpers(chat)).length === 2, { timeoutMs: 15_000, waitingFor: '2 helpers created' });

      await restartFlujo();

      const afterRestartHelpers = await flujo.api().helpers(chat);
      expect(afterRestartHelpers).toHaveLength(2);
      for (const h of afterRestartHelpers) expect(h.recovery?.classification).toBe('interrupted');

      flujo.ai.thinks = false;
      for (const h of afterRestartHelpers) {
        const resumed = await chatService.retrySubflowRecovery(h.id, 'branch');
        expect(resumed.failed).toEqual([]);
      }
      await flujo.rest();
      expect((await open(chat)).row.status).toBe('completed');

      // 2. Detached background helper (`startHelper` with deliverToParent: true): person stops the helper, parent finishes,
      // then person clicks "Go on" on the stopped helper -> its result wakes the resting parent chat!
      await flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend').saveItem(
        StorageKey.SPEECH_SETTINGS,
        {},
      );
      const bgParent = `${chat}-bg`;
      await flujo.api().sendMessage(bgParent, { clientId: 'bp1', text: `start bg ${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();

      flujo.ai.thinks = true;
      const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
        'backend/execution/flow/helperAgents/startHelper',
      );
      const bgJob = startHelper({
        parentConversationId: bgParent,
        prompt: `bg-audit-${tag}`,
        label: 'Night Auditor',
        deliverToParent: true,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout(`bg-audit-${tag}`), { timeoutMs: 15_000, waitingFor: 'bg helper thinking' });
      const bgHelpers = await flujo.api().helpers(bgParent);
      expect(bgHelpers).toHaveLength(1);
      const bgHelperId = bgHelpers[0]!.id;

      // Person presses Stop on the single helper from Details -> Helpers (while viewing bgParent in the page store)
      const device = new StandInDevice();
      const page = createChatStore(flujo.api(), device.storage());
      const leavePage = page.start();
      try {
        page.openChat(bgParent);
        await waitUntil(() => page.getState().chats.get(bgParent)?.setup !== undefined, { timeoutMs: 15_000, waitingFor: 'page opened bgParent' });
        await page.stopChat(bgHelperId, bgHelpers[0]!.run);
      } finally {
        leavePage();
      }
      expect((await bgJob).status).toBe('cancelled');
      await flujo.rest();

      // Now person presses "Go on" on the stopped helper -> it completes and delivers its result to bgParent!
      const goOnPromise = chatService.retrySubflowRecovery(bgHelperId, 'branch');
      await waitUntil(() => flujo.ai.isThinkingAbout(`bg-audit-${tag}`), { timeoutMs: 15_000, waitingFor: 'bg helper resumed' });
      await flujo.ai.goOn(`bg-audit-${tag}`, `AuditComplete_${tag}`);
      expect((await goOnPromise).failed).toEqual([]);

      await waitUntil(() => flujo.ai.isThinkingAbout(`AuditComplete_${tag}`), {
        timeoutMs: 15_000,
        waitingFor: 'recovered helper result delivered to resting parent',
      });
      await flujo.ai.goOn(`AuditComplete_${tag}`, 'Parent acknowledged audit.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect((await open(bgParent)).messages.map(m => textOf(m)).join('\n')).toContain('Parent acknowledged audit.');
    },
  },
  {
    what: 'keeps the computer awake across goal inter-turn pauses and workflow transitions, and releases sleep when waiting only for the person',
    state: 'active goal between rounds, running and person-paused workflow, usage-limit pause, and chat asking a question',
    run: async () => {
      const tag = `awake-${chats}`;
      const isAnythingAtWork = () =>
        flujo.part<typeof import('@/backend/services/stayAwake/atWork')>('backend/services/stayAwake/atWork').isAnythingAtWork();

      await flujo.rest();
      expect(await isAnythingAtWork()).toBe(false);

      // 1. Active chat goal stays at-work during the 1-second gap between rounds, drops to false when paused by the person,
      // and drops to false when the agent asks the person a question and waits all night!
      await flujo.api().sendMessage(chat, { clientId: 'aw1', text: `goal awake ${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();
      expect(await isAnythingAtWork()).toBe(false);

      flujo.ai.thinks = true;
      await chatService.setChatGoal(chat, 'Keep going until GOAL DONE');
      await waitUntil(() => flujo.ai.isThinkingAbout('Keep going until GOAL DONE'), { timeoutMs: 15_000, waitingFor: 'goal round 1' });
      expect(await isAnythingAtWork()).toBe(true);

      // Round 1 finishes without GOAL DONE -> during the 1s inter-round delay (no active runFlow!), FLUJO still reports at-work!
      await flujo.ai.goOn('Keep going until GOAL DONE', [{ name: 'list_mcp_resources', args: {} }]);
      await flujo.ai.goOn('Keep going until GOAL DONE', 'Finished batch 1.');
      await flujo.rest();
      expect(await isAnythingAtWork()).toBe(true);

      // Person pauses the goal -> immediately lets the computer sleep!
      await chatService.updateChatGoal(chat, 'pause');
      expect(await isAnythingAtWork()).toBe(false);

      // Person resumes the goal, and in round 2 the agent asks the person a question -> lets the computer sleep while waiting for the person!
      await chatService.updateChatGoal(chat, 'resume');
      await waitUntil(() => flujo.ai.isThinkingAbout('Keep going until GOAL DONE'), { timeoutMs: 15_000, waitingFor: 'goal round 2' });
      await flujo.ai.goOn('Keep going until GOAL DONE', [{
        name: 'question',
        args: { questions: [{ prompt: `Which branch ${tag}?`, options: ['main', 'dev'] }] },
      }]);
      await waitUntil(async () => (await flujo.api().needsYou()).matters.some(m => m.chat === chat && m.kind === 'question'), {
        timeoutMs: 15_000,
        waitingFor: 'question waiting for person',
      });
      expect(await isAnythingAtWork()).toBe(false);

      const matter = (await open(chat)).matters[0]!;
      await flujo.api().answerMatter(matter.id, { action: 'answer', answers: [['main']] });
      await waitUntil(() => flujo.ai.isThinkingAbout('main'), { timeoutMs: 15_000, waitingFor: 'question answered' });
      expect(await isAnythingAtWork()).toBe(true);
      await flujo.ai.goOn('main', 'GOAL DONE\nGOAL ACHIEVED');
      await flujo.rest();
      await waitUntil(async () => (await flujo.api().goal(chat))?.state === 'achieved', { timeoutMs: 15_000, waitingFor: 'goal achieved' });
      expect(await isAnythingAtWork()).toBe(false);

      // 2. Workflow reports at-work while running, and false when paused by the person or paused for out-of-credit until Continue!
      const wfChat = `${chat}-wf`;
      await flujo.api().sendMessage(wfChat, { clientId: 'wf1', text: `wf awake ${tag}`, when: 'now', setup: realSetup });
      await flujo.ai.goOn(`wf awake ${tag}`, 'Ready.');
      await flujo.rest();
      await workflowService.setChatUltracode(wfChat, 'on');

      await flujo.api().sendMessage(wfChat, { clientId: 'wf2', text: `launch wf ${tag}`, when: 'now' });
      await flujo.ai.goOn(`launch wf ${tag}`, [{
        name: 'run_workflow',
        args: {
          args: { tag },
          script: `export const meta = { name: 'Awake Flow' };
const first = await agent('wf-h1-' + args.tag, { label: 'H1' });
const second = await agent('wf-h2-' + args.tag, { label: 'H2' });
return { first, second };`,
        },
      }]);
      await waitUntil(() => flujo.ai.isThinkingAbout(`wf-h1-${tag}`), { timeoutMs: 15_000, waitingFor: 'wf-h1 started' });
      await flujo.ai.goOn(`launch wf ${tag}`, 'Launched.');
      await waitUntil(async () => (await open(wfChat)).row.status === 'completed', { timeoutMs: 15_000, waitingFor: 'wfChat idle' });
      expect(await isAnythingAtWork()).toBe(true);

      const runId = (await workflowService.listRuns(wfChat))[0]!.runId;
      await workflowService.act(wfChat, runId, 'pause');
      await flujo.ai.goOn(`wf-h1-${tag}`, 'h1-ok');
      await waitUntil(async () => (await workflowService.listRuns(wfChat))[0]?.status === 'paused', {
        timeoutMs: 15_000,
        waitingFor: 'workflow paused after h1',
      });
      await flujo.rest();
      expect(await isAnythingAtWork()).toBe(false);

      // Resume workflow: out-of-credit 402 pauses workflow and lets computer sleep until Continue!
      await workflowService.act(wfChat, runId, 'continue');
      await waitUntil(() => flujo.ai.isThinkingAbout(`wf-h2-${tag}`), { timeoutMs: 15_000, waitingFor: 'wf-h2 started' });
      await flujo.ai.goOn(`wf-h2-${tag}`, { refusal: 'Insufficient credits in your account.', status: 402 });
      await waitUntil(async () => (await workflowService.listRuns(wfChat))[0]?.status === 'paused', {
        timeoutMs: 15_000,
        waitingFor: 'workflow out-of-credit pause',
      });
      await flujo.rest();
      expect(await isAnythingAtWork()).toBe(false);

      await workflowService.act(wfChat, runId, 'continue');
      await waitUntil(() => flujo.ai.isThinkingAbout(`wf-h2-${tag}`), { timeoutMs: 15_000, waitingFor: 'wf-h2 resumed after credit top-up' });
      await flujo.ai.goOn(`wf-h2-${tag}`, 'h2-ok');
      await waitUntil(() => flujo.ai.isThinkingAbout('h1-ok'), { timeoutMs: 15_000, waitingFor: 'wf result delivered' });
      await flujo.ai.goOn('h1-ok', 'Workflow complete.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect(await isAnythingAtWork()).toBe(false);
    },
  },
  {
    what: 'runs five parallel helpers past machine capacity, retries schema JSON, reads a 60 KB helper result via flujo://run/..., handles a deleted AI, and writes to an ended helper across restart',
    state: 'parent chat with maxHelpers=2, handed-down checklist, JSON outputSchema, 150 KB result, deleted AI, and subflow_send_message across restart',
    run: async () => {
      const tag = `five-${chats}`;
      flujo.part<typeof import('@/backend/execution/flow/agentCapacityNow')>(
        'backend/execution/flow/agentCapacityNow',
      ).setAgentCapacitySettings({ maxHelpers: 2 });

      await flujo.api().sendMessage(chat, { clientId: 'p1', text: `orchestrate ${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();

      flujo.ai.thinks = true;
      const startHelper = () =>
        flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
          'backend/execution/flow/helperAgents/startHelper',
        ).startHelper;

      let sawWaitingInLine = false;
      const h1 = startHelper()(
        { parentConversationId: chat, prompt: `h1-todo-${tag}`, label: 'TodoWorker', checklist: ['Audit queries', 'Verify indexes'], deliverToParent: false },
      );
      const h2 = startHelper()(
        {
          parentConversationId: chat,
          prompt: `h2-schema-${tag}`,
          label: 'SchemaWorker',
          outputSchema: { type: 'object', properties: { passed: { type: 'number' } }, required: ['passed'] },
          deliverToParent: false,
        },
      );
      // Wait for h1 and h2 to hold the 2 background places, then launch h3, h4, and h5 together so h3 and h4 deterministically wait in line!
      await waitUntil(() => flujo.ai.isThinkingAbout(`h1-todo-${tag}`) && flujo.ai.isThinkingAbout(`h2-schema-${tag}`), {
        timeoutMs: 15_000,
        waitingFor: 'h1 and h2 occupying the 2 background places',
      });
      const h3 = startHelper()(
        { parentConversationId: chat, prompt: `h3-huge-${tag}`, label: 'HugeWorker', deliverToParent: true },
        { onProgress: e => { if (e.state === 'waiting') sawWaitingInLine = true; } },
      );
      const h4 = startHelper()(
        { parentConversationId: chat, prompt: `h4-wait-${tag}`, label: 'QueuedWorker', deliverToParent: false },
        { onProgress: e => { if (e.state === 'waiting') sawWaitingInLine = true; } },
      );
      const h5 = startHelper()({
        parentConversationId: chat,
        prompt: `h5-missing-${tag}`,
        label: 'DeletedAiWorker',
        model: 'deleted-nonexistent-ai',
        deliverToParent: false,
      });

      // Helper 5 with deleted AI fails immediately and clearly without hanging
      const r5 = await h5;
      expect(r5.status).toBe('failed');
      expect(r5.error).toContain('deleted-nonexistent-ai');

      // With maxHelpers=2 and 4 valid helpers launched together, at least 2 wait in line instead of being refused
      await waitUntil(() => sawWaitingInLine, { timeoutMs: 15_000, waitingFor: 'helpers above capacity to wait in line' });

      // Finish Helper 1 (checklist) and Helper 2 (invalid JSON first -> automatic schema retry -> valid JSON!)
      await flujo.ai.goOn(`h1-todo-${tag}`, 'Queries and indexes audited.');
      await flujo.ai.goOn(`h2-schema-${tag}`, 'Forty-two tests passed.');
      await waitUntil(() => flujo.ai.isThinkingAbout('Forty-two tests passed.'), { timeoutMs: 15_000, waitingFor: 'automatic schema retry prompt' });
      await flujo.ai.goOn('Forty-two tests passed.', '{"passed":42}');

      const [r1, r2] = await Promise.all([h1, h2]);
      expect(r1.status).toBe('completed');
      expect(r2).toMatchObject({ status: 'completed', json: { passed: 42 } });

      // Now Helper 3 (150 KB output with middle needle) and Helper 4 get their background places and run!
      const hugeBody = `HEAD_${tag} ${'A'.repeat(75_000)} MIDDLE_NEEDLE_${tag} ${'B'.repeat(75_000)} TAIL_${tag}`;
      await flujo.ai.goOn(`h3-huge-${tag}`, hugeBody);
      await flujo.ai.goOn(`h4-wait-${tag}`, 'Queued job finished.');
      const [r3, r4] = await Promise.all([h3, h4]);
      expect(r3.status).toBe('completed');
      expect(r4.status).toBe('completed');

      // Parent receives Helper 3's huge output stored as flujo://run/... and reads the middle needle via read_resource!
      await waitUntil(() => flujo.ai.isThinkingAbout(`HEAD_${tag}`), { timeoutMs: 15_000, waitingFor: 'parent to receive Helper 3 result' });
      const uriMatch = /flujo:\/\/run\/[^\s)"'\]]+/.exec(lastAiHeard());
      expect(uriMatch).toBeTruthy();
      const resourceUri = uriMatch![0].replace(/[.,;]+$/, '');
      await flujo.ai.goOn(`HEAD_${tag}`, [{
        name: 'read_resource',
        args: { uri: resourceUri, search_text: `MIDDLE_NEEDLE_${tag}` },
      }]);
      await waitUntil(() => flujo.ai.isThinkingAbout(`MIDDLE_NEEDLE_${tag}`), {
        timeoutMs: 15_000,
        waitingFor: 'read_resource to recover MIDDLE_NEEDLE from stored helper result',
      });
      await flujo.ai.goOn(`MIDDLE_NEEDLE_${tag}`, `Recovered needle for ${tag}.`);
      await flujo.rest();

      // Parent starts a turn, sends subflow_send_message to ended Helper 1, FLUJO restarts, and Helper 1 wakes and delivers its reply once!
      await flujo.api().sendMessage(chat, { clientId: 'p2', text: `ask helper ${tag}`, when: 'now' });
      await waitUntil(() => flujo.ai.isThinkingAbout(`ask helper ${tag}`), { timeoutMs: 15_000, waitingFor: 'parent turn 2' });
      const askComm = (name: string, args: Record<string, unknown>, toolCallId: string) =>
        flujo.withApps(() =>
          flujo.part<typeof import('@/backend/execution/flow/subflowCommunication')>('backend/execution/flow/subflowCommunication')
            .executeSubflowCommunicationTool(name, args, { conversationId: chat, toolCallId }),
        );
      const listed = await askComm('subflow_list', {}, `list-${tag}`) as {
        success: boolean;
        data: { agents: Array<{ conversationId: string }> };
      };
      expect(listed.success).toBe(true);
      expect(listed.data.agents.some(a => a.conversationId === r1.childConversationId)).toBe(true);

      const sent = await askComm(
        'subflow_send_message',
        { target: r1.childConversationId, message: `Followup_${tag}?` },
        `send-${tag}`,
      );
      expect(sent).toMatchObject({ success: true });

      flujo.ai.thinks = false;
      await restartFlujo();
      await flujo.rest();

      const h1Msgs = (await open(r1.childConversationId)).messages.map(m => textOf(m));
      expect(h1Msgs.filter(m => m.includes(`Followup_${tag}?`))).toHaveLength(1);
    },
  },
  {
    what: 'steers a multi-phase workflow (stop-helper, restart-helper), restarts FLUJO mid-pipeline replaying finished helpers without redoing them, and saves as /command and agent',
    state: 'Ultracode workflow with parallel(), pipeline(), phase(), log(), budget, mid-run FLUJO restart, save-command, and save-agent',
    run: async () => {
      const tag = `wffull-${chats}`;
      await flujo.api().sendMessage(chat, { clientId: 'w1', text: `init ${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();
      await workflowService.setChatUltracode(chat, 'on');

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'w2', text: `go ${tag}`, when: 'now' });
      await flujo.ai.goOn(`go ${tag}`, [{
        name: 'run_workflow',
        args: {
          budget: 50_000,
          args: { tag },
          script: `export const meta = { name: 'Release Pipeline', description: 'Checks release', phases: [{ title: 'Parallel' }, { title: 'Pipeline' }] };
phase('Parallel');
log('Starting parallel checks for ' + args.tag + ' budget=' + budget.total);
const [a, b] = await parallel([
  () => agent('parA-' + args.tag, { label: 'ParA', phase: 'Parallel' }),
  () => agent('parB-' + args.tag, { label: 'ParB', phase: 'Parallel' }),
]);
phase('Pipeline');
const piped = await pipeline(
  ['s1', 's2'],
  (item) => agent('pipe-' + item + '-' + args.tag, { label: 'Pipe-' + item, phase: 'Pipeline' }),
);
return { a, b, piped, remaining: budget.remaining() <= budget.total };`,
        },
      }]);

      await waitUntil(() => flujo.ai.isThinkingAbout(`parA-${tag}`) && flujo.ai.isThinkingAbout(`parB-${tag}`), {
        timeoutMs: 15_000,
        waitingFor: 'both parallel helpers thinking',
      });
      await flujo.ai.goOn(`go ${tag}`, 'Pipeline launched.');
      await waitUntil(async () => (await open(chat)).row.status === 'completed', { timeoutMs: 15_000, waitingFor: 'launcher idle' });

      const runId = (await workflowService.listRuns(chat))[0]!.runId;

      // Person stops ParB (position 1 -> returns null) and restarts ParA (position 0 -> aborts attempt 1, runs fresh attempt 2 and completes!)
      await workflowService.act(chat, runId, 'stop-helper', 1);
      await workflowService.act(chat, runId, 'restart-helper', 0);
      await waitUntil(
        () => flujo.ai.told.filter(t => t.includes(`parA-${tag}`)).length >= 2 && flujo.ai.thinkersAbout(`parA-${tag}`) === 1,
        { timeoutMs: 15_000, waitingFor: 'restarted ParA attempt 2 thinking' },
      );
      await flujo.ai.goOn(`parA-${tag}`, 'parA-fresh-result');

      // Pipeline starts s1 and s2; let s1 finish while s2 is still thinking, then restart FLUJO!
      await waitUntil(() => flujo.ai.isThinkingAbout(`pipe-s1-${tag}`) && flujo.ai.isThinkingAbout(`pipe-s2-${tag}`), {
        timeoutMs: 15_000,
        waitingFor: 'pipeline helpers s1 and s2 thinking',
      });
      await flujo.ai.goOn(`pipe-s1-${tag}`, 's1-finished-before-restart');
      await waitUntil(async () => {
        await flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowRunLog')>(
          'backend/execution/flow/ultracode/workflowRunLog',
        ).workflowRunStored(runId);
        const diskRun = JSON.parse(await fs.readFile(flujo.inDb('conversation-workflows', `${runId}.json`), 'utf8').catch(() => '{}')) as {
          calls?: Array<{ label?: string; state?: string; stoppedByPerson?: boolean }>;
        };
        return Boolean(
          diskRun.calls?.some(c => c.label === 'Pipe-s1' && c.state === 'completed')
          && diskRun.calls?.some(c => c.label === 'ParB' && c.stoppedByPerson),
        );
      }, { timeoutMs: 15_000, waitingFor: 'Pipe-s1 and ParB persisted on disk' });

      const s1CallsBeforeRestart = flujo.ai.told.filter(t => t.includes(`pipe-s1-${tag}`)).length;
      await restartFlujo();

      // After restart, resumeInterruptedWorkflowRuns replays ParA, ParB (null), and Pipe-s1 without calling AI for Pipe-s1 again, and runs Pipe-s2!
      await waitUntil(() => flujo.ai.isThinkingAbout(`pipe-s2-${tag}`), { timeoutMs: 15_000, waitingFor: 'Pipe-s2 resumed after restart' });
      expect(flujo.ai.told.filter(t => t.includes(`pipe-s1-${tag}`)).length).toBe(s1CallsBeforeRestart);
      await flujo.ai.goOn(`pipe-s2-${tag}`, 's2-finished-after-restart');

      await waitUntil(() => flujo.ai.isThinkingAbout('parA-fresh-result'), { timeoutMs: 15_000, waitingFor: 'workflow result delivered' });
      await flujo.ai.goOn('parA-fresh-result', 'Release workflow complete.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const completedRun = (await workflowService.listRuns(chat))[0]!;
      expect(completedRun).toMatchObject({
        status: 'completed',
        result: {
          a: 'parA-fresh-result',
          b: null,
          piped: ['s1-finished-before-restart', 's2-finished-after-restart'],
          remaining: true,
        },
      });
      expect(completedRun.logs.some(l => l.message.includes('budget=50000'))).toBe(true);

      // Save workflow as a /command and as a reusable Agent, and verify both!
      const cmdName = `relcmd-${chats}`;
      expect((await workflowService.saveCommand(chat, runId, cmdName)).name).toBe(cmdName);
      expect((await workflowService.listCommands()).some(c => c.name === cmdName)).toBe(true);

      const savedAgent = await workflowService.saveAgent(chat, runId, `Release Agent ${tag}`);
      expect(savedAgent.flowId).toBeTruthy();

      const cmdChat = `${chat}-cmd`;
      await flujo.api().sendMessage(cmdChat, {
        clientId: 'ca1',
        text: `run saved agent ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'agent', id: savedAgent.flowId, name: savedAgent.name }, apps: [], level: 'never' },
      });
      await flujo.rest();
      expect((await open(cmdChat)).row.status).toBe('completed');
    },
  },
  {
    what: 'recovers from overloaded 529 and plan-used-up pause after an 8-hour computer sleep and restart, survives mid-stream interruption, and syncs two windows across network drop',
    state: 'chat hitting 529 overloaded and 2-hour plan reset across restart and 8-hour sleep, mid-stream answer cut-off, and two windows steering with a file over broken network',
    run: async () => {
      const tag = `sleep-${chats}`;

      // 1. Overloaded (529) retries automatically, and plan used up until 2 hours from now parks in PendingPause, survives restart, and goes on after 8-hour computer sleep!
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'sl1', text: `plan-limit-${tag}`, when: 'now', setup: realSetup });
      await flujo.ai.goOn(`plan-limit-${tag}`, { status: 529, refusal: 'Overloaded' });
      await waitUntil(() => flujo.ai.isThinkingAbout(`plan-limit-${tag}`), { timeoutMs: 15_000, waitingFor: 'automatic retry after 529' });
      await flujo.ai.goOn(`plan-limit-${tag}`, {
        status: 403,
        refusal: 'You have reached your usage limit. Try again in 2 hours.',
      });
      await flujo.rest();
      expect((await open(chat)).row.resumesAt).toBeGreaterThan(Date.now());

      // Restart FLUJO before the 2 hours have elapsed -> chat stays safely parked!
      await restartFlujo();
      expect((await open(chat)).row.resumesAt).toBeGreaterThan(Date.now());

      // Computer sleeps for 8 hours -> minute look / goOnWithLeftWork wakes the parked chat and finishes it once!
      const eightHoursLater = Date.now() + 8 * 3_600_000;
      jest.spyOn(Date, 'now').mockReturnValue(eightHoursLater);
      flujo.ai.thinks = false;
      await flujo.goOnWithLeftWork({ full: false });
      await waitUntil(async () => (await open(chat)).row.status === 'completed', {
        timeoutMs: 15_000,
        waitingFor: 'parked chat resumed after 8-hour sleep',
      });
      await flujo.rest();
      jest.restoreAllMocks();

      const afterWake = await open(chat);
      expect(afterWake.row.status).toBe('completed');
      expect(afterWake.messages.filter(m => m.role === 'assistant').length).toBeGreaterThanOrEqual(1);

      // 2. Two windows over a broken network: Window 2 steers ('now') and queues ('after') with a file, plus mid-stream cut-off & restart!
      const twoWinChat = `${chat}-2w`;
      const sharedDevice = new StandInDevice();
      const win1 = createChatStore(flujo.api(), sharedDevice.storage());
      const win2 = createChatStore(flujo.api(), sharedDevice.storage());
      let closed = false;
      const leave1 = win1.start();
      const leave2 = win2.start();
      const closeWindows = () => {
        if (closed) return;
        closed = true;
        leave1();
        leave2();
      };
      try {
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(twoWinChat, { clientId: 'tw1', text: `evening-job-${tag}`, when: 'now', setup: realSetup });
        await waitUntil(() => flujo.ai.isThinkingAbout(`evening-job-${tag}`), { timeoutMs: 15_000, waitingFor: 'evening job thinking' });

        win1.openChat(twoWinChat);
        win2.openChat(twoWinChat);
        await waitUntil(
          () => win1.getState().chats.get(twoWinChat)?.setup !== undefined && win2.getState().chats.get(twoWinChat)?.setup !== undefined,
          { timeoutMs: 15_000, waitingFor: 'both windows opened chat' },
        );

        // Network drops for an hour! Window 2 sends a mid-run correction and an 'after' message with an attached file
        flujo.way.breakAll();
        const afterFile = await upload(`night-note-${tag}.txt`, `NightNote_${tag}`, 'text/plain');
        await flujo.api().sendMessage(twoWinChat, { clientId: 'tw-now', text: `steer-correction-${tag}`, when: 'now' });
        await flujo.api().sendMessage(twoWinChat, { clientId: 'tw-after', text: `after-this-${tag}`, when: 'after', files: [afterFile] });

        // AI begins streaming an answer, chat is deleted mid-stream, FLUJO restarts, and Undo restores the partial words and finishes both messages!
        await flujo.ai.begin(`evening-job-${tag}`, `PartialStream_${tag}`);
        await waitUntil(
          async () => {
            const openMessage = (await open(twoWinChat)).open?.message;
            return openMessage ? textOf(openMessage).includes(`PartialStream_${tag}`) : false;
          },
          {
            timeoutMs: 15_000,
            waitingFor: 'partial stream visible on server',
          },
        );
        await flujo.api().deleteChats([twoWinChat]);
        await waitUntil(() => !flujo.ai.isThinkingAbout(`evening-job-${tag}`), { timeoutMs: 15_000, waitingFor: 'deleted stream closed' });
        closeWindows();
        flujo.ai.thinks = false;
        await restartFlujo();
        await flujo.api().restoreChats([twoWinChat]);
        await flujo.rest();

        const win3 = createChatStore(flujo.api(), sharedDevice.storage());
        const leave3 = win3.start();
        try {
          win3.openChat(twoWinChat);
          await waitUntil(() => win3.getState().chats.get(twoWinChat)?.setup !== undefined, { timeoutMs: 15_000, waitingFor: 'win3 opened' });
          const finalTalk = await open(twoWinChat);
          expect(finalTalk.row.status).toBe('completed');
          const allText = finalTalk.messages.map(m => textOf(m)).join('\n');
          expect(allText).toContain(`PartialStream_${tag}`);
          expect(allText).toContain(`steer-correction-${tag}`);
          expect(allText).toContain(`after-this-${tag}`);
          expect(flujo.ai.told.join('\n')).toContain(`NightNote_${tag}`);
        } finally {
          leave3();
        }
      } finally {
        closeWindows();
      }
    },
  },
  {
    what: 'asks at night via a Human step, survives restart with approval, expires overdue Human deadlines, and summarizes news on next-day return',
    state: 'multi-step agent with Human approval and expiring Human step across restart, WhatGoesOn (goesOn.ts), and SinceLastVisit (newsBetween)',
    run: async () => {
      const tag = `night-${chats}`;
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
        ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });

      const nightFlowId = `night-flow-${chats}`;
      await flowService.saveFlow({
        id: nightFlowId,
        name: `Night Gate ${tag}`,
        nodes: [
          mkNode('start', 'start'),
          mkNode('gate', 'human', { mode: 'approval', prompt: `Deploy ${tag}?`, timeoutMinutes: 60 }),
          mkNode('ship', 'process', { boundModel: 'played', promptTemplate: `Deploy approved ${tag}.` }),
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'gate', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'gate', target: 'ship', data: { edgeType: 'standard' } },
        ],
      } as unknown as Flow);

      const expireFlowId = `expire-flow-${chats}`;
      await flowService.saveFlow({
        id: expireFlowId,
        name: `Short Gate ${tag}`,
        nodes: [
          mkNode('start', 'start'),
          mkNode('gate', 'human', { mode: 'approval', prompt: `Quick gate ${tag}?`, timeoutMinutes: 1, onTimeout: 'stop' }),
        ],
        edges: [{ id: 'e1', source: 'start', target: 'gate', data: { edgeType: 'standard' } }],
      } as unknown as Flow);

      const leftAt = Date.now() - 1_000;
      const askChat = `${chat}-ask`;
      const expireChat = `${chat}-exp`;

      await flujo.api().sendMessage(askChat, {
        clientId: 'n1',
        text: `release ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'agent', id: nightFlowId, name: `Night Gate ${tag}` }, apps: [], level: 'never' },
      });
      await flujo.api().sendMessage(expireChat, {
        clientId: 'n2',
        text: `quick ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'agent', id: expireFlowId, name: `Short Gate ${tag}` }, apps: [], level: 'never' },
      });
      await flujo.rest();
      await waitUntil(
        async () => {
          const { matters } = await flujo.api().needsYou();
          return matters.some(m => m.chat === askChat && m.kind === 'task')
            && matters.some(m => m.chat === expireChat && m.kind === 'task');
        },
        { timeoutMs: 15_000, waitingFor: 'both Human steps genuinely waiting at night' },
      );

      // Overnight: Short Gate's 1-minute deadline expires; FLUJO restarts; Night Gate still waits for the person in WhatGoesOn!
      const sweepReport = await flujo.withApps(() =>
        flujo.part<typeof import('@/backend/services/humanTasks/humanTaskSweep')>(
          'backend/services/humanTasks/humanTaskSweep',
        ).sweepHumanTasks(new Date(Date.now() + 5 * 60_000), { full: true }),
      );
      expect(sweepReport.continued).toBeGreaterThanOrEqual(1);
      await flujo.rest();
      expect((await open(expireChat)).messages.map(m => textOf(m)).join('\n')).toContain('Nobody answered in time.');

      await restartFlujo();

      const device = new StandInDevice();
      const page = createChatStore(flujo.api(), device.storage());
      const leavePage = page.start();
      try {
        await waitUntil(() => chatsThatAsk(page.getState()).some(m => m.chat === askChat), {
          timeoutMs: 15_000,
          waitingFor: 'WhatGoesOn (chatsThatAsk) to show Night Gate on next-day return',
        });
        expect(doesSomethingGoOn(page.getState())).toBe(true);
        expect(chatsThatAsk(page.getState()).some(m => m.chat === expireChat)).toBe(false);

        // SinceLastVisit (newsBetween) counts what happened overnight while the person was away!
        const news = await page.newsBetween(leftAt, Date.now() + 1_000);
        expect(news).toBeDefined();
        expect((news?.waiting ?? 0) + (news?.finished ?? 0) + (news?.failed ?? 0)).toBeGreaterThanOrEqual(1);

        // Person approves Night Gate -> deploy step runs once!
        const matter = (await flujo.api().needsYou()).matters.find(m => m.chat === askChat)!;
        const digest = (matter as { options?: { digest?: string } }).options?.digest;
        const beforeDeployCalls = flujo.ai.told.length;
        await flujo.api().answerMatter(matter.id, { action: 'approve', ...(digest ? { digest } : {}) });
        await flujo.rest();
        expect((await open(askChat)).row.status).toBe('completed');
        expect(flujo.ai.told.slice(beforeDeployCalls).filter(t => t.includes(`Deploy approved ${tag}.`))).toHaveLength(1);

        await page.markSeen(askChat);
      } finally {
        leavePage();
      }
    },
  },
  {
    what: 'folds a multi-day chat with files and pictures multiple times, honours /compact across restart, recovers Day-1 facts via read_resource, branches/reverts, and paginates a 3,000-message chat with cost/usage',
    state: 'small-context-window chat folded 3+ times + manual /compact across restart + flujo://run/... archive search + branch/goBack + 3,000-message chat',
    run: async () => {
      const tag = `fold-${chats}`;
      const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
      const smallModelId = `small-${chats}`;
      await saveItem(StorageKey.MODELS, [
        ...models,
        { ...models[0], id: smallModelId, name: `Small ${tag}`, contextWindow: 3_200 },
      ]);
      const smallFlowId = `small-agent-${chats}`;
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
        ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
      await flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.saveFlow({
        id: smallFlowId,
        name: `Small Agent ${tag}`,
        nodes: [
          mkNode('start', 'start'),
          mkNode('work', 'process', { boundModel: smallModelId, promptTemplate: 'You remember Day 1.' }),
        ],
        edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
      } as unknown as Flow);
      const smallSetup = { answerer: { kind: 'agent' as const, id: smallFlowId, name: `Small Agent ${tag}` }, apps: [], level: 'never' as const };

      // Day 1: standing rule + attached text file + attached 1x1 BMP picture, followed by several large turns that force multiple folds!
      const day1File = await upload(`schema-${tag}.sql`, `CREATE TABLE orders_${tag} (id INT PRIMARY KEY);`, 'text/plain');
      const bmp1x1 = Buffer.from(
        'Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAA////AA==',
        'base64',
      );
      const day1Pic = await upload(`diagram-${tag}.bmp`, bmp1x1, 'image/bmp');

      await flujo.api().sendMessage(chat, {
        clientId: 'd1-rule',
        text: `Standing rule DAY1_RULE_${tag}: never drop tables; Ticket_ID_DAY1_${tag}=ORD-99412.`,
        when: 'now',
        files: [day1File, day1Pic],
        setup: smallSetup,
      });
      await flujo.rest();

      for (let round = 1; round <= 5; round += 1) {
        await flujo.api().sendMessage(chat, {
          clientId: `d1-work-${round}`,
          text: `Round ${round} log for ${tag}: ${'Migration step verified ok. '.repeat(90)}`,
          when: 'now',
        });
        await flujo.rest();
      }

      // Person requests manual /compact right before closing FLUJO for the night -> compactionRequest survives restart!
      const compactReq = await chatService.requestCompaction(chat);
      expect(compactReq.status).toBe('requested');

      await restartFlujo();

      // Day 2 morning: person asks about Day 1's exact ticket ID; answer any compaction summarizer passes first,
      // then verify the folded turn carries a flujo://run/... archive URI so the AI recovers Ticket_ID_DAY1 via read_resource!
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'd2-ask',
        text: `Day 2 question ${tag}: what was Ticket_ID_DAY1_${tag}?`,
        when: 'now',
      });
      while (!flujo.ai.isThinkingAbout(`Day 2 question ${tag}`)) {
        await waitUntil(
          () => flujo.ai.isThinkingAbout('<folded-turns>') || flujo.ai.isThinkingAbout(`Day 2 question ${tag}`),
          { timeoutMs: 15_000, waitingFor: 'compaction summarizer or Day 2 model call' },
        );
        if (flujo.ai.isThinkingAbout('<folded-turns>')) {
          await flujo.ai.goOn('<folded-turns>', `Summary: Standing rule DAY1_RULE_${tag} never drop tables.`);
        }
      }

      const savedState = JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8')) as {
        contextCheckpoints?: Record<string, { archiveUri?: string; foldCount?: number }>;
      };
      const checkpoints = Object.values(savedState.contextCheckpoints ?? {});
      expect(checkpoints.length).toBeGreaterThan(0);
      const rawUri = checkpoints.find(c => c.archiveUri)?.archiveUri ?? /flujo:\/\/run\/[^\s)"'\]]+/.exec(lastAiHeard())?.[0];
      expect(rawUri).toBeTruthy();
      const archiveUri = rawUri!.replace(/[.,;]+$/, '');

      await flujo.ai.goOn(`Day 2 question ${tag}`, [{
        name: 'read_resource',
        args: { uri: archiveUri, search_text: `Ticket_ID_DAY1_${tag}` },
      }]);
      await waitUntil(() => flujo.ai.isThinkingAbout('ORD-99412'), {
        timeoutMs: 15_000,
        waitingFor: 'read_resource archive search to recover ORD-99412',
      });
      await flujo.ai.goOn('ORD-99412', 'The Day-1 ticket was ORD-99412.');
      flujo.ai.thinks = false;
      await flujo.rest();

      // Branching from the middle and Going back + Undo on a multi-folded chat both keep the chat valid and usable!
      const midBranch = `${chat}-mid`;
      await flujo.api().branchChat(chat, 'd1-work-3', midBranch);
      await flujo.api().sendMessage(midBranch, { clientId: 'mb1', text: `continue from middle ${tag}`, when: 'now' });
      await flujo.rest();
      expect((await open(midBranch)).row.status).toBe('completed');

      const revPreview = await flujo.api().previewGoBack(chat, 'd2-ask');
      const revOp = randomUUID();
      await flujo.api().goBack(chat, 'd2-ask', revPreview.previewId, 'chat-only', revOp);
      await flujo.api().undoGoBack(chat, revOp);
      expect((await open(chat)).messages.some(m => m.id === 'd2-ask')).toBe(true);

      // Usage & model-turn inspection (Cost.tsx / useUsage.ts / Requests.tsx) report calls accurately
      const convDetails = await chatService.getConversation(chat, { messageLimit: 5 });
      expect(convDetails.usage).toBeDefined();
      expect(convDetails.usage?.unreportedCalls).toBeGreaterThan(0);
      const meter = summarizeTokenMeter(convDetails.usage!);
      expect(meter.processedTotalTokens).toBeGreaterThanOrEqual(0);

      // 3,000-message chat opens and paginates backward cleanly without losing messages
      const threeKChat = `${chat}-3000`;
      const threeKMessages = Array.from({ length: 3_000 }, (_, i) => ({
        id: `m-${i + 1}`,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Turn ${i + 1} of 3000 in ${tag}`,
        timestamp: 1_700_000_000_000 + i * 1_000,
      }));
      const { persistConversationAtRest } = flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>(
        'backend/execution/flow/persistConversationState',
      );
      await persistConversationAtRest(threeKChat, {
        conversationId: threeKChat,
        title: `Three Thousand ${tag}`,
        flowId: 'agent',
        source: 'chat',
        status: 'completed',
        messages: threeKMessages,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_003_000_000,
      } as never);

      const opened3k = await flujo.api().openChat(threeKChat, { limit: 50 });
      expect(opened3k.messages).toHaveLength(50);
      expect(textOf(opened3k.messages[0]!)).toContain('Turn 2951 of 3000');
      expect(textOf(opened3k.messages.at(-1)!)).toContain('Turn 3000 of 3000');

      const olderPage = await flujo.api().messages(threeKChat, { before: opened3k.messages[0]!.id, limit: 100 });
      expect(olderPage.messages).toHaveLength(100);
      expect(textOf(olderPage.messages.at(-1)!)).toContain('Turn 2950 of 3000');
    },
  },
  {
    what: 'continues goals, helpers, and compaction in a second workspace while default-workspace is open and across a FLUJO restart',
    state: 'chat with active goal and helper in workspace-two while default-workspace has its own chat open across restart',
    run: async () => {
      const tag = `ws2-${chats}`;
      const ws2 = 'workspace-two';

      const createdWs = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: ws2 }),
      });
      expect([200, 201, 409]).toContain(createdWs.status);

      // Copy model & agent config into workspace-two
      const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const defaultModels = await loadItem(StorageKey.MODELS, []);
      const defaultAgent = await flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.getFlow('agent');
      const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
      await runWithWorkspace(ws2, async () => {
        await saveItem(StorageKey.MODELS, defaultModels);
        if (defaultAgent) {
          await flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.saveFlow(defaultAgent);
        }
      });

      // Default workspace has its own chat open
      await flujo.api().sendMessage(chat, { clientId: 'dw1', text: `default-only-${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();

      // Start a chat with an active goal in workspace-two via ?workspace=workspace-two while default-workspace is open
      const ws2Chat = `other-ws-${chats}`;
      const sendRes = await fetch(`/v1/chat/conversations/${ws2Chat}/messages?workspace=${ws2}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'w2-m1', text: `ws2-work-${tag}`, when: 'now', setup: realSetup }),
      });
      expect([200, 202]).toContain(sendRes.status);
      await flujo.rest();

      flujo.ai.thinks = true;
      const goalRes = await fetch(`/v1/chat/conversations/${ws2Chat}/goal?workspace=${ws2}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `Finish ws2 goal ${tag}` }),
      });
      expect([200, 201]).toContain(goalRes.status);
      await waitUntil(() => flujo.ai.isThinkingAbout(`Finish ws2 goal ${tag}`), {
        timeoutMs: 15_000,
        waitingFor: 'workspace-two goal round 1 started',
      });

      // Default workspace must NOT see workspace-two's chat!
      const defaultList = await flujo.api().list({});
      const defaultIds = [...Object.values(defaultList.groups).flat(), ...defaultList.rows].map(r => r.id);
      expect(defaultIds).toContain(chat);
      expect(defaultIds).not.toContain(ws2Chat);

      // Restart FLUJO while workspace-two's goal turn is running -> startup sweeps resume workspace-two and achieve the goal!
      await restartFlujo();
      await waitUntil(() => flujo.ai.isThinkingAbout(`Finish ws2 goal ${tag}`), {
        timeoutMs: 15_000,
        waitingFor: 'workspace-two goal resumed after restart',
      });
      await flujo.ai.goOn(`Finish ws2 goal ${tag}`, 'Workspace two complete!\nGOAL ACHIEVED');
      flujo.ai.thinks = false;
      await flujo.rest();

      await waitUntil(async () => {
        const ws2GoalAfter = await (await fetch(`/v1/chat/conversations/${ws2Chat}/goal?workspace=${ws2}`)).json() as {
          goal: { state: string } | null;
        };
        return ws2GoalAfter.goal?.state === 'achieved';
      }, { timeoutMs: 15_000, waitingFor: 'workspace-two goal settled as achieved' });
    },
  },
];



describe('everyday work that goes on for days', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
