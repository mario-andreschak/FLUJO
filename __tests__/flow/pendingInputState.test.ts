import type { SharedState } from '@/backend/execution/flow/types';
import {
  abandonPendingInputs,
  addPendingInput,
  claimPendingInputEffect,
  settlePendingInput,
  parkOldestWaitingConversation,
  waitingConversationToPark,
} from '@/backend/execution/flow/pendingInputState';

const state = (conversationId: string): SharedState => ({
  conversationId,
  status: 'running',
  messages: [],
} as unknown as SharedState);

const question = (id: string, toolCallId: string, askedAt: number) => ({
  id,
  kind: 'question' as const,
  toolCallId,
  runId: 'run-1',
  askedAt,
  askedBy: { kind: 'model' as const },
  text: 'Choose',
  questions: [{ prompt: 'Choose', options: ['A', 'B'], custom: false }],
});

describe('durable pending input state', () => {
  it('keeps a question open after six hours and preserves its exact tool call across restart', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-23T12:00:00Z'));
    const original = state('chat-1');
    addPendingInput(original, question('question-1', 'call-17', Date.now()));

    jest.advanceTimersByTime(6 * 60 * 60 * 1000);
    const restarted = JSON.parse(JSON.stringify(original)) as SharedState;

    expect(restarted.pendingInputs).toEqual([
      expect.objectContaining({ id: 'question-1', toolCallId: 'call-17' }),
    ]);
    expect(restarted.status).toBe('waiting');

    const settled = settlePendingInput(restarted, 'question-1', {
      action: 'answer',
      value: [['A']],
      toolResult: 'Choose: A',
      answeredAt: Date.now(),
    });
    expect(settled?.input.toolCallId).toBe('call-17');
    expect(restarted.pendingInputs).toEqual([]);
    jest.useRealTimers();
  });

  it('returns the first answer when the same matter is answered twice', () => {
    const chat = state('chat-1');
    addPendingInput(chat, question('question-1', 'call-1', 1));

    const first = settlePendingInput(chat, 'question-1', {
      action: 'answer',
      value: [['A']],
      toolResult: 'Choose: A',
      answeredAt: 2,
    });
    const second = settlePendingInput(chat, 'question-1', {
      action: 'answer',
      value: [['B']],
      toolResult: 'Choose: B',
      answeredAt: 3,
    });

    expect(second).toEqual(first);
    expect(chat.pendingInputAnswers).toEqual([
      expect.objectContaining({ value: [['A']], toolResult: 'Choose: A' }),
    ]);
  });

  it('keeps two questions independent and closes them only on an explicit outcome', () => {
    const chat = state('chat-1');
    addPendingInput(chat, question('question-1', 'call-1', 1));
    addPendingInput(chat, question('question-2', 'call-2', 2));

    settlePendingInput(chat, 'question-2', {
      action: 'decline',
      toolResult: 'The person declined to answer.',
      answeredAt: 3,
    });

    expect(chat.pendingInputs).toEqual([expect.objectContaining({ id: 'question-1' })]);
    expect(chat.pendingInputAnswers).toEqual([expect.objectContaining({ inputId: 'question-2' })]);
  });

  it.each(['stop', 'delete'] as const)('rejects a later answer after %s', (reason) => {
    const chat = state('chat-1');
    addPendingInput(chat, question('question-1', 'call-1', 1));
    abandonPendingInputs(chat, reason);

    expect(settlePendingInput(chat, 'question-1', {
      action: 'answer',
      value: [['A']],
      toolResult: 'Choose: A',
      answeredAt: 2,
    })).toBeUndefined();
    expect(chat.pendingInputs).toEqual([]);
  });

  it('keeps helper ownership through serialization', () => {
    const chat = state('parent');
    addPendingInput(chat, {
      ...question('helper-question', 'helper-call', 1),
      askedBy: { kind: 'helper', conversationId: 'helper-chat', helperId: 'helper-1' },
    });

    const restarted = JSON.parse(JSON.stringify(chat)) as SharedState;
    expect(restarted.pendingInputs?.[0]).toEqual(expect.objectContaining({
      askedBy: { kind: 'helper', conversationId: 'helper-chat', helperId: 'helper-1' },
      toolCallId: 'helper-call',
    }));
  });

  it('parks the conversation that has waited longest when memory is needed', () => {
    const newer = state('newer');
    const oldest = state('oldest');
    addPendingInput(newer, question('new', 'call-new', 20));
    addPendingInput(oldest, question('old', 'call-old', 10));

    expect(waitingConversationToPark([newer, oldest])?.conversationId).toBe('oldest');
    const park = jest.fn(() => true);
    expect(parkOldestWaitingConversation([newer, oldest], park)).toBe(true);
    expect(park).toHaveBeenCalledWith(oldest);
    expect(oldest.pendingInputParkRequestedAt).toEqual(expect.any(Number));
  });

  it('claims an approved effect once, including after a restart', () => {
    const chat = state('chat-1');
    addPendingInput(chat, {
      id: 'approval-1',
      kind: 'approval',
      toolCallId: 'call-1',
      runId: 'run-1',
      askedAt: 1,
      askedBy: { kind: 'model' },
      text: 'Run send_email?',
      toolCall: { id: 'call-1', type: 'function', function: { name: 'send_email', arguments: '{}' } },
    });
    settlePendingInput(chat, 'approval-1', {
      action: 'approve',
      toolResult: 'approved',
      answeredAt: 2,
    });

    expect(claimPendingInputEffect(chat, 'approval-1')?.input.toolCallId).toBe('call-1');
    const restarted = JSON.parse(JSON.stringify(chat)) as SharedState;
    expect(claimPendingInputEffect(restarted, 'approval-1')).toBeUndefined();
  });
});
