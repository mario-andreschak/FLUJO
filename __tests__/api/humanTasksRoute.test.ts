/**
 * The Human step answer API (#1095): list waiting steps, open one, answer it.
 *
 * Runs a real flow to a real wait in a throwaway data folder. Only the unlock and
 * local-request guards are replaced. The answer route replies with a receipt first and
 * continues the run in the background, so the tests wait for the saved state to move on.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Flow, FlowNode } from '@/shared/types/flow';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
const mockLoadConversationState = jest.fn();
jest.mock('@/backend/execution/flow/loadConversationState', () => {
  const actual = jest.requireActual('@/backend/execution/flow/loadConversationState');
  return { ...actual, loadConversationState: (...args: unknown[]) => mockLoadConversationState(...args) };
});
const assertLocalRequestMock = jest.fn((): Response | null => null);
jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: (...args: unknown[]) => assertLocalRequestMock(...(args as [])),
}));
jest.mock('@/backend/services/mcp', () => {
  const known: Record<string, unknown> = { loadServerConfigs: async () => [], setNodeRoots: () => undefined };
  return { mcpService: new Proxy(known, { get: (target, name: string) => target[name] ?? (async () => ({})) }) };
});
jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: async () => null, loadFlows: async () => [] },
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { GET as list } from '@/app/api/human-tasks/route';
import { GET as read, POST as answer } from '@/app/api/human-tasks/[requestId]/route';
import { parseHumanTaskCall } from '@/utils/shared/humanStep';
import {
  FINISHED_RETENTION_MS,
  getHumanTaskEntry,
  pruneHumanTaskEntries,
} from '@/backend/services/humanTasks/humanTaskIndex';
import { saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { waitUntil } from '../helpers/waitFor';

const realLoadConversationState = jest.requireActual<typeof import('@/backend/execution/flow/loadConversationState')>(
  '@/backend/execution/flow/loadConversationState',
).loadConversationState;

jest.setTimeout(30_000);

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

function reviewFlow(id: string): Flow {
  return {
    id,
    name: id,
    nodes: [
      node('start', 'start'),
      node('draft', 'static', { outputTemplate: 'Draft text.' }),
      node('review', 'human', { mode: 'edit', title: 'Check the email', prompt: 'Fix anything wrong.' }),
      node('send', 'static', { outputTemplate: 'Sent: ${var:review.value}' }),
      node('end', 'finish'),
    ],
    edges: [
      { id: 'a', source: 'start', target: 'draft', data: { edgeType: 'standard' } },
      { id: 'b', source: 'draft', target: 'review', data: { edgeType: 'standard' } },
      { id: 'c', source: 'review', target: 'send', data: { edgeType: 'standard' } },
      { id: 'd', source: 'send', target: 'end', data: { edgeType: 'standard' } },
    ],
  } as unknown as Flow;
}

function manyReviewFlow(id: string): Flow {
  const reviews = Array.from({ length: 21 }, (_item, index) => node(`review-${index}`, 'human', {
    mode: 'approval', title: `Check ${index + 1}`, prompt: `Approve item ${index + 1}.`,
  }));
  const nodes = [node('start', 'start'), ...reviews, node('end', 'finish')];
  return {
    id, name: id, nodes,
    edges: nodes.slice(0, -1).map((current, index) => ({
      id: `edge-${index}`, source: current.id, target: nodes[index + 1].id, data: { edgeType: 'standard' },
    })),
  } as unknown as Flow;
}

const params = (requestId: string) => ({ params: Promise.resolve({ requestId }) });
const post = (requestId: string, body: unknown) => answer(new Request(`http://localhost/api/human-tasks/${requestId}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}) as never, params(requestId) as never);
const open = (requestId: string) => read(new Request(`http://localhost/api/human-tasks/${requestId}`) as never, params(requestId) as never);

/** The run's status once it has ended, whether it completed or failed. */
async function runEnded(conversationId: string): Promise<string | undefined> {
  const status = () => FlowExecutor.conversationStates.get(conversationId)?.status;
  await waitUntil(() => status() === 'completed' || status() === 'error', { waitingFor: `run ${conversationId} to end` });
  return status();
}

describe('/api/human-tasks', () => {
  let dataDir: string;
  let previousDataDir: string | undefined;

  beforeEach(async () => {
    previousDataDir = process.env.FLUJO_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-human-tasks-'));
    process.env.FLUJO_DATA_DIR = dataDir;
    await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
    FlowExecutor.clearFlowCache();
    FlowExecutor.conversationStates.clear();
    assertLocalRequestMock.mockReset().mockReturnValue(null);
    mockLoadConversationState.mockReset().mockImplementation(realLoadConversationState);
  });

  afterEach(async () => {
    FlowExecutor.conversationStates.clear();
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  });

  async function waitingStep(conversationId: string) {
    const result = await runFlow({
      conversationId, flowDefinition: reviewFlow(conversationId), prompt: 'Go.',
      source: 'api', mode: 'conversation', flujo: true, userTurn: true,
    });
    return parseHumanTaskCall(result.pendingToolCalls![0])!;
  }

  it('lists waiting steps without their content', async () => {
    const view = await waitingStep('listed');

    const body = await (await list(new Request('http://localhost/api/human-tasks') as never)).json();

    expect(body.tasks).toEqual([expect.objectContaining({
      requestId: view.requestId, conversationId: 'listed', title: 'Check the email', mode: 'edit', status: 'waiting',
    })]);
    expect(JSON.stringify(body)).not.toContain('Draft text.');
    expect(JSON.stringify(body)).not.toContain('Fix anything wrong.');
  });

  it('shows one step with its content and digest, and reading changes nothing', async () => {
    const view = await waitingStep('opened');

    const response = await open(view.requestId);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      requestId: view.requestId, status: 'waiting', candidate: 'Draft text.', prompt: 'Fix anything wrong.', digest: view.digest,
    });
    expect(FlowExecutor.conversationStates.get('opened')?.status).toBe('awaiting_tool_approval');
  });

  it('saves an answer, replies with a receipt at once, then continues the run', async () => {
    const view = await waitingStep('answered');

    const response = await post(view.requestId, { action: 'submit', digest: view.digest, value: 'Better text.', idempotencyKey: 'tap-1' });
    const body = await response.json();

    expect(response.status).toBe(202);
    expect(body).toMatchObject({ status: 'decided', repeat: false, receipt: { requestId: view.requestId, outcome: 'submitted' } });
    expect(await runEnded('answered')).toBe('completed');
    expect(FlowExecutor.conversationStates.get('answered')?.messages.at(-1)?.content).toBe('Sent: Better text.');

    // A client that lost the reply can send the same answer again and get the same receipt.
    const again = await post(view.requestId, { action: 'submit', digest: view.digest, value: 'Better text.', idempotencyKey: 'tap-1' });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ status: 'applied', repeat: true, receipt: { decisionId: body.receipt.decisionId } });
    expect((await post(view.requestId, { action: 'decline' })).status).toBe(409);
    const after = await (await open(view.requestId)).json();
    expect(after).toMatchObject({ status: 'applied', receipt: { decisionId: body.receipt.decisionId, outcome: 'submitted' } });
  });

  it('returns the oldest receipt after more than 20 answers, seven-day cleanup, and restart', async () => {
    const conversationId = 'many-answers';
    const started = await runFlow({
      conversationId, flowDefinition: manyReviewFlow(conversationId), prompt: 'Go.',
      source: 'api', mode: 'conversation', flujo: true, userTurn: true,
    });
    let view = parseHumanTaskCall(started.pendingToolCalls![0])!;
    const first = view;
    let firstDecisionId = '';
    for (let index = 0; index < 21; index += 1) {
      await waitUntil(async () => (await getHumanTaskEntry(view.requestId))?.status === 'waiting', {
        waitingFor: `Human step ${index + 1} to be saved`,
      });
      const response = await post(view.requestId, {
        action: 'approve', digest: view.digest, idempotencyKey: `tap-${index}`, conversationId,
      });
      const body = await response.json();
      expect([200, 202]).toContain(response.status);
      if (index === 0) firstDecisionId = body.receipt.decisionId;
      if (index < 20) {
        await waitUntil(() => {
          const next = FlowExecutor.conversationStates.get(conversationId)?.humanTask;
          return next !== undefined && next.requestId !== view.requestId;
        }, { waitingFor: `Human step ${index + 2}` });
        view = FlowExecutor.conversationStates.get(conversationId)!.humanTask!;
      }
    }
    expect(await runEnded(conversationId)).toBe('completed');
    expect(FlowExecutor.conversationStates.get(conversationId)?.humanTaskLog).toHaveLength(21);
    expect(FlowExecutor.conversationStates.get(conversationId)?.humanTaskLog?.[0]?.requestId).toBe(first.requestId);

    await pruneHumanTaskEntries(new Date(Date.now() + FINISHED_RETENTION_MS + 1));
    expect(await getHumanTaskEntry(first.requestId)).toBeNull();
    FlowExecutor.clearFlowCache();
    FlowExecutor.conversationStates.clear();

    const repeated = await post(first.requestId, { action: 'approve', digest: first.digest, idempotencyKey: 'tap-0', conversationId });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ status: 'applied', repeat: true, receipt: { decisionId: firstDecisionId } });
  });

  it('refuses an answer without the digest, and a wrong one, and keeps waiting', async () => {
    const view = await waitingStep('refused');

    expect((await post(view.requestId, { action: 'approve', value: 'x' })).status).toBe(409);
    expect((await post(view.requestId, { action: 'approve', digest: 'sha256:old', value: 'x' })).status).toBe(409);
    expect((await post(view.requestId, { action: 'maybe' })).status).toBe(400);
    expect(FlowExecutor.conversationStates.get('refused')?.status).toBe('awaiting_tool_approval');
  });

  it('declines without a digest and stops the run', async () => {
    const view = await waitingStep('declined');

    const response = await post(view.requestId, { action: 'decline' });

    expect(response.status).toBe(202);
    expect(await runEnded('declined')).toBe('completed');
    expect(FlowExecutor.conversationStates.get('declined')?.messages.at(-1)?.content).toBe('Not approved.');
  });

  it('keeps the same local-request guard as the chat answer route', async () => {
    const view = await waitingStep('guarded');
    assertLocalRequestMock.mockReturnValue(Response.json({ error: 'Forbidden' }, { status: 403 }));

    expect((await post(view.requestId, { action: 'decline' })).status).toBe(403);
    expect((await open(view.requestId)).status).toBe(403);
  });

  it('keeps a waiting step in the list after a momentary chat read error', async () => {
    const view = await waitingStep('unreadable');
    FlowExecutor.conversationStates.clear();
    const readError = Object.assign(new Error('storage is busy'), { code: 'EBUSY' });
    mockLoadConversationState.mockImplementationOnce(async (_conversationId: string, options?: { throwOnReadError?: boolean }) => {
      if (options?.throwOnReadError) throw readError;
      return undefined;
    });

    expect(await (await list(new Request('http://localhost/api/human-tasks') as never)).json()).toEqual({ tasks: [] });
    expect(await getHumanTaskEntry(view.requestId)).toMatchObject({ status: 'waiting' });

    expect(await (await list(new Request('http://localhost/api/human-tasks') as never)).json()).toMatchObject({
      tasks: [expect.objectContaining({ requestId: view.requestId, status: 'waiting' })],
    });
  });

  it('stops listing a step whose run ended, and remembers it as cancelled', async () => {
    const view = await waitingStep('ended');
    const state = FlowExecutor.conversationStates.get('ended')!;
    state.status = 'error';
    await saveItem('conversations/ended' as StorageKey, state);

    const body = await (await list(new Request('http://localhost/api/human-tasks') as never)).json();

    expect(body.tasks).toEqual([]);
    expect(await getHumanTaskEntry(view.requestId)).toMatchObject({ status: 'cancelled' });
  });

  it('returns 404 for a step it does not know', async () => {
    expect((await post('no-such-step', { action: 'decline' })).status).toBe(404);
  });
});
