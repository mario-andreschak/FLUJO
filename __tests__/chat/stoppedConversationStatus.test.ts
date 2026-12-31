/**
 * Regression tests for stopped vs errored conversation/helper status (#1760).
 */
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import {
  isStoppedConversation,
  resolveDisplayConversationStatus,
} from '@/utils/shared/conversationStatus';
import {
  BACKGROUND_CHILD_STALLED_REASON,
  createRunAbortGuard,
  isIntentionalCancellationAbort,
  isStallAbortSignal,
} from '@/backend/execution/flow/cancellation';
import { summarizeConversation } from '@/backend/execution/flow/conversationSummaryStore';
import type { SharedState } from '@/backend/execution/flow/types';
import { makeLocalRequest } from '../utils/localRequest';

jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: jest.fn(async () => undefined),
}));

const baseState = (overrides: Partial<SharedState> = {}): SharedState => ({
  conversationId: 'helper-1',
  title: 'slow one',
  flowId: 'helper-flow-1',
  status: 'error',
  createdAt: 1,
  updatedAt: 2,
  messages: [],
  trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
  ...overrides,
} as unknown as SharedState);

describe('stopped vs errored conversation status (#1760)', () => {
  it('distinguishes user/workflow stops from genuine execution errors', () => {
    expect(isStoppedConversation({ status: 'stopped' })).toBe(true);
    expect(isStoppedConversation({ status: 'error', isCancelled: true })).toBe(true);
    expect(
      isStoppedConversation({
        status: 'error',
        recovery: { classification: 'cancelled' },
      }),
    ).toBe(true);

    // Genuine failures stay errors
    expect(isStoppedConversation({ status: 'error' })).toBe(false);
    expect(
      isStoppedConversation({
        status: 'error',
        recovery: { classification: 'permanent_failure' },
      }),
    ).toBe(false);
    expect(
      isStoppedConversation({
        status: 'error',
        recovery: { classification: 'retryable_failure' },
      }),
    ).toBe(false);
    expect(
      isStoppedConversation({
        status: 'error',
        recovery: { classification: 'interrupted' },
      }),
    ).toBe(false);

    // A conversation later resumed and completed is never stopped
    expect(
      isStoppedConversation({
        status: 'completed',
        recovery: { classification: 'cancelled' },
      }),
    ).toBe(false);
  });

  it('projects cancelled error states to stopped while preserving all other statuses', () => {
    expect(
      resolveDisplayConversationStatus({
        status: 'error',
        recovery: { classification: 'cancelled' },
      }),
    ).toBe('stopped');
    expect(
      resolveDisplayConversationStatus({
        status: 'error',
        recovery: { classification: 'permanent_failure' },
      }),
    ).toBe('error');
    expect(resolveDisplayConversationStatus({ status: 'completed' })).toBe('completed');
    expect(resolveDisplayConversationStatus({ status: 'running' })).toBe('running');
    expect(resolveDisplayConversationStatus({ status: 'capped' })).toBe('capped');
    expect(resolveDisplayConversationStatus(undefined)).toBeUndefined();
  });

  it('does not treat a background-child stall abort as an intentional user stop', () => {
    const userStop = new AbortController();
    userStop.abort();
    expect(isStallAbortSignal(userStop.signal)).toBe(false);
    expect(isIntentionalCancellationAbort(userStop.signal)).toBe(true);

    const stalled = new AbortController();
    stalled.abort(BACKGROUND_CHILD_STALLED_REASON);
    expect(isStallAbortSignal(stalled.signal)).toBe(true);
    expect(isIntentionalCancellationAbort(stalled.signal)).toBe(false);

    const stoppedState = baseState({
      status: 'running',
      lastError: { message: 'This operation was aborted' },
    });
    const stopGuard = createRunAbortGuard(stoppedState, userStop.signal, new Map());
    expect(stopGuard.reconcile(false)).toBe('cancelled');
    expect(stoppedState.isCancelled).toBe(true);
    expect(stoppedState.lastError).toBeUndefined();
    expect(stoppedState.lastResponse).toEqual({ success: false, error: 'Execution cancelled by user.' });

    const cancelledToolReport = {
      success: false,
      error: 'Execution cancelled.',
      errorDetails: { code: 'static_tool_cancelled' },
    };
    const reportedState = baseState({ status: 'error', lastResponse: cancelledToolReport });
    const reportedGuard = createRunAbortGuard(reportedState, userStop.signal, new Map());
    expect(reportedGuard.reconcile(false)).toBe('cancelled');
    expect(reportedState.lastResponse).toBe(cancelledToolReport);

    const stalledState = baseState({ status: 'running' });
    const stallGuard = createRunAbortGuard(stalledState, stalled.signal, new Map());
    expect(stallGuard.reconcile(true)).toBe('stalled');
    expect(stalledState.isCancelled).toBe(false);
    expect(stalledState.status).toBe('error');
    expect(stalledState.lastResponse).toMatchObject({ success: false, errorDetails: { code: 'helper-stood-still' } });
  });

  it('omits lastError from conversation summaries for stopped helpers while keeping it for genuine failures', () => {
    const stoppedSummary = summarizeConversation(
      baseState({
        status: 'error',
        isCancelled: true,
        lastResponse: { success: false, error: 'Execution cancelled by user.' },
        recovery: {
          version: 1,
          runId: 'run-1',
          attemptId: 'attempt-1',
          attempt: 1,
          classification: 'cancelled',
          startedAt: 1,
          updatedAt: 2,
          failure: {
            category: 'user_cancelled',
            message: 'Execution was cancelled by the user.',
            retryable: false,
          },
        },
      }),
      'helper-1',
    );
    expect(stoppedSummary.lastError).toBeUndefined();
    expect(stoppedSummary.recovery?.classification).toBe('cancelled');

    const failedSummary = summarizeConversation(
      baseState({
        status: 'error',
        lastResponse: { success: false, error: 'Provider 500 Internal Server Error' },
        recovery: {
          version: 1,
          runId: 'run-2',
          attemptId: 'attempt-2',
          attempt: 1,
          classification: 'permanent_failure',
          startedAt: 1,
          updatedAt: 3,
          failure: {
            category: 'provider_failure',
            message: 'Provider 500 Internal Server Error',
            retryable: false,
          },
        },
      }),
      'helper-2',
    );
    expect(failedSummary.lastError?.message).toContain('Provider 500');
  });

  it('omits lastError on GET /v1/chat/conversations/[id] for a stopped helper and preserves it for a real error', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-stopped-detail-'));
    const convDir = path.join(tmpDir, 'workspaces', 'default-workspace', 'db', 'conversations');
    await fs.mkdir(convDir, { recursive: true });
    process.env.FLUJO_DATA_DIR = tmpDir;
    jest.resetModules();

    try {
      const { GET } = await import('@/app/v1/chat/conversations/[conversationId]/route');
      const { FlowExecutor } = await import('@/backend/execution/flow/FlowExecutor');

      await fs.writeFile(
        path.join(convDir, 'stopped-helper.json'),
        JSON.stringify(
          baseState({
            conversationId: 'stopped-helper',
            title: 'slow one',
            status: 'error',
            isCancelled: true,
            lastResponse: { success: false, error: 'Execution cancelled by user.' },
            recovery: {
              version: 1,
              runId: 'run-stop',
              attemptId: 'attempt-stop',
              attempt: 1,
              classification: 'cancelled',
              startedAt: 1,
              updatedAt: 10,
              failure: {
                category: 'user_cancelled',
                message: 'Execution was cancelled by the user.',
                retryable: false,
              },
            },
          }),
        ),
        'utf-8',
      );
      await fs.writeFile(
        path.join(convDir, 'failed-helper.json'),
        JSON.stringify(
          baseState({
            conversationId: 'failed-helper',
            title: 'broken helper',
            status: 'error',
            lastResponse: { success: false, error: 'Upstream provider crashed' },
            recovery: {
              version: 1,
              runId: 'run-fail',
              attemptId: 'attempt-fail',
              attempt: 1,
              classification: 'permanent_failure',
              startedAt: 1,
              updatedAt: 11,
              failure: {
                category: 'provider_failure',
                message: 'Upstream provider crashed',
                retryable: false,
              },
            },
          }),
        ),
        'utf-8',
      );

      const makeDetailRequest = (url: string) => {
        const req = makeLocalRequest({ url });
        return Object.assign(req, { nextUrl: new URL(url) });
      };

      const stoppedRes = await GET(
        makeDetailRequest('http://localhost:4200/v1/chat/conversations/stopped-helper'),
        { params: Promise.resolve({ conversationId: 'stopped-helper' }) },
      );
      const stoppedBody = await stoppedRes.json();
      expect(stoppedRes.status).toBe(200);
      expect(stoppedBody.recovery?.classification).toBe('cancelled');
      expect(stoppedBody.lastError).toBeUndefined();

      const failedRes = await GET(
        makeDetailRequest('http://localhost:4200/v1/chat/conversations/failed-helper'),
        { params: Promise.resolve({ conversationId: 'failed-helper' }) },
      );
      const failedBody = await failedRes.json();
      expect(failedRes.status).toBe(200);
      expect(failedBody.status).toBe('error');
      expect(failedBody.lastError?.message).toContain('Upstream provider crashed');

      FlowExecutor.conversationStates.clear();
    } finally {
      delete process.env.FLUJO_DATA_DIR;
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
