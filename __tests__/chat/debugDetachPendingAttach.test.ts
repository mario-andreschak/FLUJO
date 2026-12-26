/**
 * #1648: closing the debugger must cancel an attach that has not paused yet.
 *
 * Attaching to a running agent asks the run to pause at its next safe point.
 * When the person closes the debugger before that pause, the run must finish
 * on its own instead of stopping and waiting in a debugger nobody has open.
 *
 * The engine is a tiny start -> process stand-in whose first step stays open
 * (like a long model call) until the test releases it, so attach and close
 * both land while the run is busy.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import { makeLocalRequest } from '../utils/localRequest';

const START = '077cfac0-start';
const PROCESS = 'ef2a3c01-process';
const CONV_ID = 'conv-debug-detach-1';

jest.mock('@/backend/execution/flow/FlowExecutor', () => {
  const S = '077cfac0-start';
  const P = 'ef2a3c01-process';
  const EDGE = `${S}->${P}`;
  const conversationStates = jest.requireActual('@/backend/execution/flow/conversationStateRegistry').getConversationStates();
  const ranNodes: string[] = [];
  const gate: { entered?: () => void; release?: Promise<void> } = {};
  const lookup: { entered?: () => void; release?: Promise<void> } = {};
  return {
    FlowExecutor: {
      conversationStates,
      __ranNodes: ranNodes,
      __gate: gate,
      __lookup: lookup,
      clearFlowCache: jest.fn(),
      executeStep: jest.fn(async (sharedState: any) => {
        const nodeId = sharedState.currentNodeId ?? S;
        sharedState.currentNodeId = nodeId;
        ranNodes.push(nodeId);
        if (nodeId === S) {
          gate.entered?.();
          await gate.release;
          return { sharedState, action: EDGE };
        }
        sharedState.lastResponse = 'Done';
        sharedState.messages.push({
          role: 'assistant', content: 'Done', id: 'assistant-1', timestamp: 2, processNodeId: P,
        });
        return { sharedState, action: 'FINAL_RESPONSE' };
      }),
      resolveHandoff: jest.fn(async (sharedState: any, action: string) => (
        sharedState.currentNodeId === S && action === EDGE
          ? { isSuccessorEdge: true, targetNodeId: P }
          : { isSuccessorEdge: false, targetNodeId: null }
      )),
      peekNextNodeId: jest.fn(async (sharedState: any) => {
        if (lookup.release) {
          lookup.entered?.();
          await lookup.release;
        }
        return sharedState.currentNodeId ?? S;
      }),
    },
  };
});

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));

jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: jest.fn(async () => {}),
}));

jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async () => undefined),
  migrateArrayFileToCollection: jest.fn(async () => undefined),
  loadCollectionItem: jest.fn(async () => undefined),
  assertSafeCollectionId: (id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error(`Unsafe collection item id: ${JSON.stringify(id)}`);
    }
  },
}));

import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { DELETE as detach, POST as attach } from '@/app/v1/chat/conversations/[conversationId]/debug/attach/route';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;
const ranNodes = (FlowExecutor as any).__ranNodes as string[];
const gate = (FlowExecutor as any).__gate as { entered?: () => void; release?: Promise<void> };
const lookup = (FlowExecutor as any).__lookup as { entered?: () => void; release?: Promise<void> };
const routeContext = { params: Promise.resolve({ conversationId: CONV_ID }) };
let openRun: { reply: Promise<any>; finish: () => void } | undefined;
let finishLookup: (() => void) | undefined;

/** Holds the run's next-node lookup, the last wait before an attach pauses; resolves once the run is in it. */
function holdNextNodeLookup() {
  lookup.release = new Promise<void>((done) => { finishLookup = done; });
  return new Promise<void>((done) => { lookup.entered = done; });
}

function seedIdleConversation() {
  conversationStates.set(CONV_ID, {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    flowId: 'flow-1',
    conversationId: CONV_ID,
    status: 'completed',
    breakpoints: [PROCESS],
    originalRequireApproval: false,
    createdAt: 1,
    updatedAt: 1,
  } as unknown as SharedState);
}

/** Starts a turn and resolves once its first step is busy; `finish` lets that step end. */
async function startBusyRun() {
  let finish!: () => void;
  gate.release = new Promise<void>((done) => { finish = done; });
  const busy = new Promise<void>((done) => { gate.entered = done; });
  const reply = processChatCompletion(
    { model: 'flow-TestFlow', messages: [{ role: 'user', content: 'hi', processNodeId: START }] } as any,
    true,
    false,
    false,
    CONV_ID,
    false,
    true,
  );
  await busy;
  openRun = { reply: reply.then((response: any) => response.json()), finish };
  return openRun;
}

beforeEach(() => {
  conversationStates.clear();
  ranNodes.length = 0;
  seedIdleConversation();
});

afterEach(async () => {
  finishLookup?.();
  finishLookup = undefined;
  lookup.release = undefined;
  openRun?.finish();
  await openRun?.reply.catch(() => undefined);
  openRun = undefined;
});

describe('closing the debugger before an attach pauses (#1648)', () => {
  it('lets the run finish without pausing', async () => {
    const run = await startBusyRun();

    expect((await attach(makeLocalRequest(), routeContext)).status).toBe(200);
    const closed = await detach(makeLocalRequest(), routeContext);
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({ success: true, paused: false });

    run.finish();
    const body = await run.reply;

    expect(body.status).toBe('completed');
    expect(ranNodes).toEqual([START, PROCESS]);
    const state = conversationStates.get(CONV_ID)!;
    expect(state.debugPauseRequested).toBe(false);
    expect(state.breakpoints).toEqual([]);
  });

  it('lets the run finish when the debugger closes while the run is getting ready to pause', async () => {
    const run = await startBusyRun();
    await attach(makeLocalRequest(), routeContext);
    const lookingUp = holdNextNodeLookup();
    run.finish();
    await lookingUp;

    const closed = await detach(makeLocalRequest(), routeContext);
    expect(await closed.json()).toEqual({ success: true, paused: false });
    finishLookup!();

    expect((await run.reply).status).toBe('completed');
    expect(ranNodes).toEqual([START, PROCESS]);
  });

  it('still pauses when the debugger stays open', async () => {
    const run = await startBusyRun();

    await attach(makeLocalRequest(), routeContext);
    run.finish();
    const body = await run.reply;

    expect(body.status).toBe('paused_debug');
  });

  it('tells the closing debugger when the pause already landed, so it can resume the run', async () => {
    const run = await startBusyRun();
    await attach(makeLocalRequest(), routeContext);
    run.finish();
    expect((await run.reply).status).toBe('paused_debug');

    const closed = await detach(makeLocalRequest(), routeContext);

    expect(await closed.json()).toEqual({ success: true, paused: true });
  });
});
