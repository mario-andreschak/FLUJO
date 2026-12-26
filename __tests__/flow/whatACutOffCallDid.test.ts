import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { conversationLogFiles } from '@/backend/execution/flow/conversationFiles';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { commitRecoveryCheckpoint, initializeRecovery } from '@/backend/execution/flow/recoveryCheckpoint';
import type { SharedState } from '@/backend/execution/flow/types';
import { openMattersOf } from '@/backend/services/pendingInputs/openMatters';
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import { askEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { mcpService } from '@/backend/services/mcp';
import { withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import type { MatterOptions } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { canonicalRealpath } from '@/utils/realpath';
import { addApp, restartKeepingFiles, startApps } from '../helpers/chatInFolder';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, saveChat, says } from '../helpers/chatOnDisk';
import { goneProcess } from '../helpers/goneProcess';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));

let project: string;
const keyOf = (id: string) => `conversations/${id}` as StorageKey;
startApps();

beforeAll(async () => {
  keepLogsNextToChats();
  project = await canonicalRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-cut-off-')));
  await fs.writeFile(path.join(project, 'old.txt'), 'before');
});
afterAll(() => fs.rm(project, { recursive: true, force: true }));

/** The app does this and then says nothing any more, until FLUJO is gone. */
async function appDoes(chat: SharedState, toolCallId: string, change: () => Promise<unknown>): Promise<void> {
  const app = `app-of-${chat.conversationId}`;
  let isDone = false;
  addApp(app, { run_it: async () => { await change(); isDone = true; await new Promise(() => undefined); } });
  void withToolCallOfRun({ toolCallId, conversationId: chat.conversationId!, runId: 'run' }, () =>
    mcpService.callTool(app, 'run_it', { folder: project }, undefined, undefined, undefined, undefined, 'host', `run:${chat.conversationId}`));
  await waitUntil(() => isDone);
}

/** The file then says that a FLUJO that is gone works in the chat. */
function belongsToGoneFlujo(chat: SharedState): SharedState {
  Object.assign(chat.recovery!, { ownerId: 'a FLUJO that is gone', owner: goneProcess(1) });
  return chat;
}

let asks: boolean;
beforeEach(() => { asks = true; });

/** A chat whose step has begun and in which the AI wants to make the calls. */
async function chatInAStep(id: string, ...toolCallIds: string[]): Promise<SharedState> {
  const chat: SharedState = {
    ...newChat(id), status: 'running', currentNodeId: 'work', toolNameMap: { run_it: { server: 'srv', tool: 'run_it' } }, ...asks && { requireApproval: true },
  };
  initializeRecovery(chat, id);
  getConversationStates().set(id, chat);
  await addAndSave(belongsToGoneFlujo(chat), [says('question'), {
    id: 'answer', role: 'assistant', content: null, timestamp: 1,
    tool_calls: toolCallIds.map((toolCallId) => ({ id: toolCallId, type: 'function', function: { name: 'run_it', arguments: '{}' } })),
  }]);
  await commitRecoveryCheckpoint(keyOf(id), chat, { phase: 'node:before', nodeId: 'work', safe: true, durability: 'logged' });
  return chat;
}

const begin = (chat: SharedState, ...toolCallIds: string[]) => commitRecoveryCheckpoint(keyOf(chat.conversationId!), chat, {
  phase: 'tool:before', nodeId: 'work', safe: false, effectStatus: 'pending', durability: 'logged',
  tools: toolCallIds.map((toolCallId) => ({ toolCallId, name: 'run_it', readOnly: false, idempotent: false })),
});

/** FLUJO is killed and started again. What the person is asked then about the calls. */
async function askedAfterRestart(chat: SharedState): Promise<Array<MatterOptions['decision']>> {
  const id = chat.conversationId!;
  await flushConversationLog(id);
  await restartFlujo(id);
  await restartKeepingFiles();
  await loadConversationState(id, { throwOnReadError: true });
  const { matters } = await openMattersOf(id, shownAppNames);
  return matters.map(({ options }) => options as MatterOptions['decision']);
}

it('is told by what each call had said last', async () => {
  const chat = await chatInAStep('said', 'talks', 'silent');
  await begin(chat, 'talks', 'silent');
  await saveChat(belongsToGoneFlujo(chat));
  const emit = executionEventBus.emitterFor('said');
  for (const message of ['copied 1 of 3\n', '[still running, 10 s]', '[still running, 20 s]', 'copied 2 of 3\n']) {
    emit({ type: 'tool:progress', toolCallId: 'talks', name: 'run_it', progress: 1, message });
  }
  await waitUntil(async () => (await fs.readFile(path.join(conversationLogFiles(), 'said.jsonl'), 'utf8')).includes('"tool:output"'));
  const [talks, silent] = await askedAfterRestart(chat);
  expect(talks).toMatchObject({ tool: 'run_it', startedAt: expect.any(Number), output: 'copied 1 of 3\n[still running, 20 s]\ncopied 2 of 3\n' });
  expect(silent).not.toHaveProperty('output');
}, 20_000);

it.each([['before the step began', false], ['while the call ran', true]])('is told by the files that changed since it began, with the chat saved %s', async (_, isSaved) => {
  const id = isSaved ? 'saved-late' : 'saved-early';
  const chat = await chatInAStep(id, 'writes');
  await begin(chat, 'writes');
  if (isSaved) await saveChat(belongsToGoneFlujo(chat));
  await appDoes(chat, 'writes', async () => {
    await fs.writeFile(path.join(project, `${id}.txt`), 'new');
    await fs.writeFile(path.join(project, 'old.txt'), `changed by ${id}`);
  });
  const [asked] = await askedAfterRestart(chat);
  expect(asked.fileCount).toBe(2);
  expect(asked.files!.sort()).toEqual([path.join(project, 'old.txt'), path.join(project, `${id}.txt`)].sort());
});

it('reads the same when nobody is asked, and looks for itself', async () => {
  asks = false;
  const chat = await chatInAStep('looks', 'writes');
  await begin(chat, 'writes');
  executionEventBus.emitterFor('looks')({ type: 'tool:progress', toolCallId: 'writes', name: 'run_it', progress: 1, message: 'copied 1 of 3\n' });
  await waitUntil(async () => (await fs.readFile(path.join(conversationLogFiles(), 'looks.jsonl'), 'utf8')).includes('"tool:output"'));
  await appDoes(chat, 'writes', () => fs.writeFile(path.join(project, 'looks.txt'), 'new'));
  expect(await askedAfterRestart(chat)).toEqual([]);
  const { messages, status } = (await loadConversationState('looks'))!;
  expect(status).toBe('awaiting_tool_approval');
  const [result] = messages.flatMap(({ role, content }) => role === 'tool' ? [String(content)] : []);
  for (const known of ['nobody knows whether it finished', 'copied 1 of 3', path.join(project, 'looks.txt')]) expect(result).toContain(known);
}, 20_000);

it('gives a Static step no advice, because no AI reads it there', async () => {
  asks = false;
  const chat = await chatInAStep('static', 'writes');
  chat.staticHold = { nodeId: 'work', entryIndex: 0, toolCallId: 'writes', argumentsJson: '{}' };
  await begin(chat, 'writes');
  await saveChat(belongsToGoneFlujo(chat));
  expect(await askedAfterRestart(chat)).toEqual([]);
  const result = (await loadConversationState('static'))!.messages.find(({ role }) => role === 'tool');
  expect(result).toMatchObject({ content: 'FLUJO was closed while this call ran, so nobody knows whether it finished.', toolFailed: true });
});

it('says nothing about files when none changed, and names the others also when FLUJO does not keep how they were any more', async () => {
  const same = await chatInAStep('nothing-changed', 'writes');
  await begin(same, 'writes');
  await appDoes(same, 'writes', async () => undefined);
  const [unchanged] = await askedAfterRestart(same);
  const lost = await chatInAStep('state-gone', 'writes');
  await begin(lost, 'writes');
  await appDoes(lost, 'writes', () => fs.writeFile(path.join(project, 'lost.txt'), 'new'));
  await askEarlierFiles('forgetAll', {});
  await saveChat(belongsToGoneFlujo(lost));
  const [gone] = await askedAfterRestart(lost);
  expect(Object.keys(unchanged).sort()).toEqual(['app', 'arguments', 'startedAt', 'tool']);
  expect(gone.files).toEqual([path.join(project, 'lost.txt')]);
});
