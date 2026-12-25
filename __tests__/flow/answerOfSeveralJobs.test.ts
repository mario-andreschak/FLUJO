/** An agent that ends with a step for several helpers answers with what all of them wrote, wherever that answer goes. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Flow, FlowNode } from '@/shared/types/flow';

const mockStoredFlows = new Map<string, unknown>();
jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: async (id: string) => mockStoredFlows.get(id) ?? null, loadFlows: async () => [...mockStoredFlows.values()] },
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));

import { latestAssistantMedia, latestAssistantText } from '@/backend/execution/flow/conversationMessages';
import { finalAnswerOfTurn } from '@/backend/execution/flow/finishAnswer';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { getFlowRunEventBus, type FlowEvent } from '@/backend/services/scheduler/flowRunEventBus';

const step = (id: string, type: string, properties: Record<string, unknown> = {}): FlowNode => ({
  id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties },
});
const agent = (id: string, middle: FlowNode): Flow => ({
  id, name: id, nodes: [step('start', 'start'), middle, step('end', 'finish')],
  edges: [
    { id: 'to-middle', source: 'start', target: middle.id, data: { edgeType: 'standard' } },
    { id: 'to-end', source: middle.id, target: 'end', data: { edgeType: 'standard' } },
  ],
});

let dataDir: string;
const dataDirBefore = process.env.FLUJO_DATA_DIR;
beforeAll(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-several-jobs-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  for (const [id, text] of [['ann', 'Dear Ann.'], ['bob', 'Dear Bob.']]) mockStoredFlows.set(id, agent(id, step('write', 'static', { outputTemplate: text })));
});
afterAll(async () => {
  if (dataDirBefore === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = dataDirBefore;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
});

it('gives the answers of all jobs to whoever asked and to whatever waits for the end', async () => {
  const events: FlowEvent[] = [];
  const stopListening = getFlowRunEventBus().subscribe((event) => events.push(event));
  const writeBoth = step('both', 'subflow', {
    parallelSubflowIds: ['ann', 'bob'], inputMode: 'isolated', promptTemplate: 'Write.', resultPresentation: 'joined',
  });

  const result = await runFlow({
    conversationId: 'two-letters', flowDefinition: agent('letters', writeBoth), prompt: 'Go.', source: 'api', mode: 'conversation', userTurn: true,
  });
  stopListening();

  const both = expect.stringMatching(/Dear Ann\.[^]*Dear Bob\./);
  expect(result).toMatchObject({ status: 'completed', outputText: both });
  expect(events).toContainEqual(expect.objectContaining({ flowId: 'letters', outputText: both }));
});

it('keeps the words and files of all jobs together, and nothing of the step before', () => {
  const picture = (name: string) => [{ type: 'image' as const, resourceUri: name, mimeType: 'image/png' }];
  const job = (laneIndex: number, laneCount: number, text: string) => ({
    id: text, role: 'assistant', content: text, timestamp: 1, media: picture(text),
    subflowResult: { subflowId: 'child', laneIndex, laneCount, status: 'completed' },
  }) as FlujoChatMessage;
  const messages = [job(0, 2, 'draft 1'), job(1, 2, 'draft 2'), job(0, 3, 'one'), job(1, 3, 'two'), job(2, 3, 'three')];

  expect(latestAssistantText(messages)).toBe('one\n\ntwo\n\nthree');
  expect(latestAssistantMedia(messages)).toEqual(['one', 'two', 'three'].flatMap(picture));
  expect(finalAnswerOfTurn(messages)?.content).toBe('one\n\ntwo\n\nthree');
});
