import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { conversationLogFiles } from '@/backend/execution/flow/conversationFiles';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { ResolvedNode } from '@/backend/execution/flow/engine/FlowEngine';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { commitRecoveryCheckpoint, initializeRecovery } from '@/backend/execution/flow/recoveryCheckpoint';
import type { SharedState } from '@/backend/execution/flow/types';
import { openMattersOf } from '@/backend/services/pendingInputs/openMatters';
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import { captureBefore } from '@/backend/services/snapshot/snapshotHook';
import type { MatterOptions } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, saveChat, says } from '../helpers/chatOnDisk';
import { goneProcess } from '../helpers/goneProcess';
import { waitUntil } from '../helpers/waitFor';

let project: string;
const keyOf = (id: string) => `conversations/${id}` as StorageKey;
jest.mock('@/backend/services/snapshot/toolCallFiles', () => ({ foldersWithSavedStates: async () => [project] }));

beforeAll(async () => {
  keepLogsNextToChats();
  project = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-cut-off-'));
  await simpleGit(project).init();
  await fs.writeFile(path.join(project, 'old.txt'), 'before');
});
afterAll(() => fs.rm(project, { recursive: true, force: true }));

const work = {
  id: 'work', name: 'Work', type: 'process', handle: { node_params: { properties: { mcpNodes: [{ properties: { boundServer: 'files' } }] } } },
} as unknown as ResolvedNode;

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
  await captureBefore(work, chat, executionEventBus.emitterFor(id));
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

it.each([['before the step began', false], ['while the call ran', true]])('is told by the files that changed since the step began, with the chat saved %s', async (_, isSaved) => {
  const id = isSaved ? 'saved-late' : 'saved-early';
  const chat = await chatInAStep(id, 'writes');
  await begin(chat, 'writes');
  if (isSaved) await saveChat(belongsToGoneFlujo(chat));
  await fs.writeFile(path.join(project, `${id}.txt`), 'new');
  await fs.writeFile(path.join(project, 'old.txt'), `changed by ${id}`);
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
  await fs.writeFile(path.join(project, 'looks.txt'), 'new');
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

it('says nothing about files when none changed, or their saved state is gone', async () => {
  const same = await chatInAStep('nothing-changed', 'writes');
  await begin(same, 'writes');
  const [unchanged] = await askedAfterRestart(same);
  const lost = await chatInAStep('state-gone', 'writes');
  await begin(lost, 'writes');
  lost.recovery!.folders = { [project]: '0'.repeat(40) };
  await saveChat(belongsToGoneFlujo(lost));
  const [gone] = await askedAfterRestart(lost);
  for (const asked of [unchanged, gone]) expect(Object.keys(asked).sort()).toEqual(['app', 'arguments', 'startedAt', 'tool']);
});
