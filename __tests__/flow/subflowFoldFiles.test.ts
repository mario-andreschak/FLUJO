jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: async ({ prompt, conversationId }: { prompt: string; conversationId: string }) =>
    ({ status: 'completed', outputText: `DONE:${prompt}`, conversationId, sharedState: {} }),
}));
jest.mock('@/backend/services/flow/index', () => ({ flowService: { getFlow: async (id: string) => ({ id, name: id }) } }));

import { promises as fs } from 'node:fs';
import { conversationMessageFiles, conversationStateFile } from '@/backend/execution/flow/conversationFiles';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { SubflowNode } from '@/backend/execution/flow/nodes/SubflowNode';
import { hasSubflowFoldFence } from '@/backend/execution/flow/subflowFoldFence';
import { getSubflowRecoveryOptions, readPersistedSubflowParent } from '@/backend/execution/flow/subflowRecovery';
import type { SubflowNodeParams } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, savedFile, saveChat, says } from '../helpers/chatOnDisk';
import { waitUntil } from '../helpers/waitFor';

const texts = (messages: readonly FlujoChatMessage[]) => messages.map(message => message.content);
const params = { id: 'sub', type: 'subflow', properties: {
  subflowId: 'child', inputMode: 'isolated', promptTemplate: 'work', spawnBriefs: ['first', 'second'],
  saveConversation: true, resultPresentation: 'separate',
} } as unknown as SubflowNodeParams;

async function runningParent(conversationId: string) {
  const parent = newChat(conversationId);
  Object.assign(parent, { logicalRunId: 'run', status: 'running', currentNodeId: 'sub' });
  getConversationStates().set(conversationId, parent);
  await addAndSave(parent, [says('question'), says('answer', 'I ask two others', 'assistant')]);
  const node = new SubflowNode();
  node.successors = new Map([['NEXT', {} as SubflowNode]]);
  const prepared = await node.prep(parent, params);
  const result = await node.execCore(prepared);
  return { parent, fold: () => node.post(prepared, result, parent, params) };
}

beforeAll(keepLogsNextToChats);

it('keeps the whole parent chat when it is saved while the answers of its nested flows are being saved', async () => {
  const { parent, fold } = await runningParent('fold-parent');
  expect((await savedFile('fold-parent')).messageSegments).toHaveLength(1);
  const folding = fold();
  await waitUntil(() => hasSubflowFoldFence(parent), { waitingFor: 'the answers to be saved' });
  await Promise.all([folding, saveChat(parent)]);

  const whole = ['text of question', 'I ask two others', expect.stringContaining('DONE:first'), expect.stringContaining('DONE:second')];
  expect(texts(parent.messages)).toEqual(whole);
  await restartFlujo('fold-parent');
  expect(texts((await loadConversationState('fold-parent'))!.messages)).toEqual(whole);
});

it('takes over only the answers, once, when their save is reported as failed', async () => {
  const { parent, fold } = await runningParent('fold-reported-failed');
  const rename = fs.rename.bind(fs);
  const failure = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to);
    if (String(to) === conversationStateFile('fold-reported-failed')) throw new Error('the answer of the disk got lost');
  });
  try {
    const folding = fold();
    await waitUntil(() => hasSubflowFoldFence(parent), { waitingFor: 'the answers to be saved' });
    parent.messages.push(says('meanwhile'));
    await expect(folding).resolves.toBe('NEXT');
  } finally { failure.mockRestore(); }
  expect(texts(parent.messages)).toEqual(['text of question', 'I ask two others', 'text of meanwhile',
    expect.stringContaining('DONE:first'), expect.stringContaining('DONE:second')]);
});

it('reads a saved parent with its messages, and its family without them', async () => {
  const parent = newChat('fold-family');
  parent.status = 'error';
  await addAndSave(parent, [says('question')]);
  await restartFlujo('fold-family');
  expect(texts((await readPersistedSubflowParent('fold-family'))!.messages)).toEqual(['text of question']);
  const reads = [jest.spyOn(fs, 'open'), jest.spyOn(fs, 'readFile')];
  await expect(getSubflowRecoveryOptions('fold-family')).resolves.toMatchObject({ canRetryBranch: true });
  const files = reads.flatMap(read => read.mock.calls.map(([file]) => String(file)));
  reads.forEach(read => read.mockRestore());
  expect(files).toContain(conversationStateFile('fold-family'));
  expect(files.filter(file => file.startsWith(conversationMessageFiles('fold-family')))).toEqual([]);
});
