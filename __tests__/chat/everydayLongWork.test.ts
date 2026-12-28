/**
 * Everyday combinations in work that goes on for days: goals, helper agents,
 * Ultracode workflows, long tool calls and pauses, provider limits and sleep,
 * multi-fold compaction and 3,000-message chats, second windows, restarts and
 * workspaces — against the real FLUJO server, real routes, real runs and real
 * files. Only the AI is played.
 */
import { randomUUID } from 'node:crypto';
import { filesOf, textOf } from '@/frontend/chat/talk/messageContent';
import { chatService } from '@/frontend/services/chat';
import { workflowService } from '@/frontend/services/workflows';
import type { FileReference } from '@/shared/types/chatPage';
import { StorageKey } from '@/shared/types/storage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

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
];

describe('everyday work that goes on for days', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
