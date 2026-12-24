/**
 * Issue #258 — the synthetic `question` tool that lets a model ask the user a
 * structured multiple-choice question mid-run and keep working with the answer.
 *
 * Pins:
 *  - buildQuestionTool exposes the deterministic definition with opencode's
 *    guidance (no self-authored "Other"; recommended-first; auto free-text);
 *  - executeQuestionTool emits `run:awaiting_question`, blocks on the registry,
 *    and resolves with the formatted prose when answered (single + multi + custom);
 *  - decline halts cleanly (declined flag, not a tool error);
 *  - unattended runs with a conversation save and wait; only a run without a
 *    conversation falls back to a problem report.
 */

import {
  buildQuestionTool,
  executeQuestionTool,
  isQuestionToolName,
  formatAnswers,
  QUESTION_TOOL_NAME,
  CUSTOM_OPTION_LABEL,
  observeQuestionResolution,
  UNATTENDED_QUESTION_REPLY,
  PendingQuestionParkedError,
} from '@/backend/execution/flow/handlers/runQuestionTool';
import {
  resolvePendingQuestion,
  declinePendingQuestion,
  listAllPendingQuestions,
  clearPendingQuestions,
  parkPendingQuestions,
} from '@/backend/services/questionRegistry';
import type { RawExecutionEvent } from '@/shared/types/execution/events';
import { isUnattendedFlowInvocation, type SharedState } from '@/backend/execution/flow/types';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';

/** Grab the questionId from the emitted run:awaiting_question event. */
async function emittedQuestionId(emit: jest.Mock): Promise<string> {
  let call = emit.mock.calls.find((item) => (item[0] as RawExecutionEvent).type === 'run:awaiting_question');
  while (!call) {
    await new Promise<void>(resolve => setImmediate(resolve));
    call = emit.mock.calls.find((item) => (item[0] as RawExecutionEvent).type === 'run:awaiting_question');
  }
  return (call[0] as { questionId: string }).questionId;
}

describe('buildQuestionTool', () => {
  it('exposes a deterministic `question` tool with the required guidance', () => {
    const tool = buildQuestionTool();
    expect(tool.name).toBe(QUESTION_TOOL_NAME);
    expect(isQuestionToolName(tool.name)).toBe(true);
    expect(isQuestionToolName('something_else')).toBe(false);
    // opencode guidance carried verbatim so the model behaves the same.
    const desc = tool.description ?? '';
    expect(desc).toContain('(Recommended)');
    expect(desc).toContain(CUSTOM_OPTION_LABEL);
    expect(desc.toLowerCase()).toContain('other');
    // Schema shape.
    const props = tool.inputSchema.properties as Record<string, unknown>;
    expect(props.questions).toBeDefined();
    expect(tool.inputSchema.required).toContain('questions');
  });

  it('is byte-identical across calls (prefix-cache stability)', () => {
    expect(JSON.stringify(buildQuestionTool())).toBe(JSON.stringify(buildQuestionTool()));
  });
});

describe('executeQuestionTool — guards', () => {
  it('refuses when there is no conversation to scope the question to', async () => {
    const outcome = await executeQuestionTool(
      { questions: [{ prompt: 'x', options: ['a'] }] },
      {},
    );
    expect(outcome.success).toBe(false);
    expect(outcome.error).toMatch(/not available/i);
  });

  it.each(['schedule', 'trigger', 'subflow', 'mcp', 'internal'] as const)(
    'saves and waits for a person in an unattended %s run that has a chat',
    async (source) => {
      const conversationId = `c-${source}`;
      const live = {
        conversationId,
        source,
        status: 'running',
        messages: [],
        ephemeral: true,
      } as unknown as SharedState;
      const emit = jest.fn();
      getConversationStates().set(conversationId, live);
      try {
        const pending = executeQuestionTool(
          { questions: [{ prompt: 'x', options: ['a'] }] },
          { conversationId, emit, unattended: isUnattendedFlowInvocation(source) },
        );
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'run:awaiting_question' }));
        const questionId = (emit.mock.calls.find(call =>
          (call[0] as RawExecutionEvent).type === 'run:awaiting_question')![0] as { questionId: string }).questionId;
        expect(live.pendingInputs).toEqual([
          expect.objectContaining({ id: questionId, askedBy: { kind: 'automation' } }),
        ]);
        expect(resolvePendingQuestion(conversationId, questionId, [['a']])).toBe(true);
        await expect(pending).resolves.toMatchObject({ success: true });
      } finally {
        clearPendingQuestions(conversationId);
        getConversationStates().delete(conversationId);
      }
    },
  );

  it('keeps a question as a problem report only when the run has no chat to save it with (#1701)', async () => {
    const live = {
      source: 'schedule',
      logicalRunId: 'run-7',
      ephemeral: true,
    } as SharedState;
    getConversationStates().set('unsaved', live);
    try {
      const outcome = await executeQuestionTool(
        { questions: [{ prompt: 'Which printer?', options: ['A'] }] },
        { runId: 'run-7', unattended: true },
      );
      expect(outcome).toEqual({
        success: true,
        data: `${UNATTENDED_QUESTION_REPLY} If this blocks you, call report_problem.`,
      });
      expect(live.problemReports?.at(-1)).toMatchObject({
        kind: 'missing_input',
        detail: 'Asked while nobody could answer: Which printer? (A)',
      });
    } finally {
      getConversationStates().delete('unsaved');
    }
  });

  it('rejects an empty questions array', async () => {
    const outcome = await executeQuestionTool({ questions: [] }, { conversationId: 'c1' });
    expect(outcome.success).toBe(false);
  });
});

describe('executeQuestionTool — interactive resolve', () => {
  beforeEach(() => {
    getConversationStates().set('conv-q', {
      conversationId: 'conv-q', status: 'running', messages: [], ephemeral: true,
    } as unknown as SharedState);
  });

  afterEach(() => {
    clearPendingQuestions('conv-q');
    getConversationStates().delete('conv-q');
  });

  it('emits run:awaiting_question, auto-appends the custom option, and resolves with prose', async () => {
    const emit = jest.fn();
    const pending = executeQuestionTool(
      { questions: [{ prompt: 'Pick a color', options: ['Red', 'Blue'] }] },
      { conversationId: 'conv-q', emit },
    );

    await emittedQuestionId(emit);
    const evt = emit.mock.calls.find((c) => (c[0] as RawExecutionEvent).type === 'run:awaiting_question')![0] as {
      questionId: string;
      questions: Array<{ options: string[]; custom?: boolean }>;
    };
    // custom defaults ON → the free-text option is appended.
    expect(evt.questions[0].options).toEqual(['Red', 'Blue', CUSTOM_OPTION_LABEL]);

    // Registry has the pending question exposed to the headless inbox.
    expect(listAllPendingQuestions().some((q) => q.questionId === evt.questionId)).toBe(true);

    expect(resolvePendingQuestion('conv-q', evt.questionId, [['Blue']])).toBe(true);
    const outcome = await pending;
    expect(outcome.success).toBe(true);
    expect(String(outcome.data)).toContain('Pick a color');
    expect(String(outcome.data)).toContain('Blue');
  });

  it('admits a synchronous answer while publishing the prompt', async () => {
    const emit = jest.fn(event => {
      if (event.type === 'run:awaiting_question') {
        expect(resolvePendingQuestion('conv-q', event.questionId, [['Blue']])).toBe(true);
      }
    });
    await expect(executeQuestionTool(
      { questions: [{ prompt: 'Pick a color', options: ['Red', 'Blue'] }] },
      { conversationId: 'conv-q', emit },
    )).resolves.toMatchObject({ success: true, data: expect.stringContaining('Blue') });
  });

  it('observes structured answers without changing prose or retaining an observer on reused args', async () => {
    const observer = jest.fn();
    const args = observeQuestionResolution({ questions: [{ prompt: 'Color?', options: ['Blue'] }] }, observer);
    const emit = jest.fn(event => {
      if (event.type === 'run:awaiting_question') resolvePendingQuestion('conv-q', event.questionId, [['Blue']]);
    });
    await expect(executeQuestionTool(args, { conversationId: 'conv-q', emit })).resolves.toMatchObject({ data: expect.stringContaining('Blue') });
    expect(observer).toHaveBeenCalledWith({ action: 'answer', answers: [['Blue']] });
    await executeQuestionTool(args, { conversationId: 'conv-q', emit });
    expect(observer).toHaveBeenCalledTimes(1);
  });

  it('declines only the observed request on cancellation and leaves its sibling answerable', async () => {
    const controller = new AbortController();
    const observer = jest.fn();
    const args = observeQuestionResolution({ questions: [{ prompt: 'Cancel?', options: ['Yes'] }] }, observer, controller.signal);
    const emit = jest.fn();
    const first = executeQuestionTool(args, { conversationId: 'conv-q', emit });
    const firstId = await emittedQuestionId(emit);
    const otherEmit = jest.fn();
    const sibling = executeQuestionTool({ questions: [{ prompt: 'Keep?', options: ['Yes'] }] }, { conversationId: 'conv-q', emit: otherEmit });
    controller.abort();
    await expect(first).resolves.toMatchObject({ declined: true });
    expect(observer).toHaveBeenCalledWith({ action: 'decline' });
    expect(resolvePendingQuestion('conv-q', firstId, [['Yes']])).toBe(false);
    expect(resolvePendingQuestion('conv-q', await emittedQuestionId(otherEmit), [['Yes']])).toBe(true);
    await expect(sibling).resolves.toMatchObject({ success: true, data: expect.stringContaining('Yes') });
  });

  it('never publishes an observed prompt whose request was already cancelled', async () => {
    const controller = new AbortController(); controller.abort();
    const observer = jest.fn(); const emit = jest.fn();
    await expect(executeQuestionTool(observeQuestionResolution(
      { questions: [{ prompt: 'Cancelled?', options: ['Yes'] }] }, observer, controller.signal,
    ), { conversationId: 'conv-q', emit })).resolves.toMatchObject({ declined: true });
    expect(emit).not.toHaveBeenCalled();
    expect(observer).toHaveBeenCalledWith({ action: 'decline' });
  });

  it('does not append the custom option when custom:false', async () => {
    const emit = jest.fn();
    const pending = executeQuestionTool(
      { questions: [{ prompt: 'q', options: ['a', 'b'], custom: false }] },
      { conversationId: 'conv-q', emit },
    );
    await emittedQuestionId(emit);
    const evt = emit.mock.calls.find((c) => (c[0] as RawExecutionEvent).type === 'run:awaiting_question')![0] as {
      questionId: string;
      questions: Array<{ options: string[] }>;
    };
    expect(evt.questions[0].options).toEqual(['a', 'b']);
    resolvePendingQuestion('conv-q', evt.questionId, [['a']]);
    await pending;
  });

  it('serializes multi-select and free-text answers into the prose', async () => {
    const emit = jest.fn();
    const pending = executeQuestionTool(
      {
        questions: [
          { prompt: 'Toppings?', options: ['Cheese', 'Ham'], multiple: true },
          { prompt: 'Anything else?', options: [] },
        ],
      },
      { conversationId: 'conv-q', emit },
    );
    const qid = await emittedQuestionId(emit);
    // q0: two picks; q1: a free-text answer (the custom option's typed value).
    resolvePendingQuestion('conv-q', qid, [['Cheese', 'Ham'], ['extra crispy']]);
    const outcome = await pending;
    expect(outcome.success).toBe(true);
    expect(String(outcome.data)).toContain('Cheese, Ham');
    expect(String(outcome.data)).toContain('extra crispy');
  });

  it('halts cleanly on decline (declined flag, not a tool error)', async () => {
    const emit = jest.fn();
    const pending = executeQuestionTool(
      { questions: [{ prompt: 'q', options: ['a'] }] },
      { conversationId: 'conv-q', emit },
    );
    const qid = await emittedQuestionId(emit);
    expect(declinePendingQuestion('conv-q', qid)).toBe(true);
    const outcome = await pending;
    expect(outcome.success).toBe(true);
    expect(outcome.declined).toBe(true);
    expect(String(outcome.data)).toMatch(/declined/i);
  });

  it('keeps old timeout input waiting until a real answer arrives', async () => {
    const emit = jest.fn();
    const pending = executeQuestionTool(
      { questions: [{ prompt: 'q', options: ['a'] }] },
      { conversationId: 'conv-q', emit, timeoutMs: 5 },
    );
    const questionId = await emittedQuestionId(emit);
    expect(listAllPendingQuestions()).toEqual(expect.arrayContaining([
      expect.objectContaining({ questionId }),
    ]));
    expect(resolvePendingQuestion('conv-q', questionId, [['a']])).toBe(true);
    await expect(pending).resolves.toMatchObject({ success: true });
  });

  it('unwinds a live wait when memory pressure parks its saved question', async () => {
    const emit = jest.fn();
    const pending = executeQuestionTool(
      { questions: [{ prompt: 'q', options: ['a'] }] },
      { conversationId: 'conv-q', emit },
    );
    await emittedQuestionId(emit);
    expect(parkPendingQuestions('conv-q')).toBe(1);
    await expect(pending).rejects.toBeInstanceOf(PendingQuestionParkedError);
    expect(getConversationStates().get('conv-q')?.pendingInputs).toHaveLength(1);
  });
});

describe('formatAnswers', () => {
  it('joins multiple selections and keeps question order', () => {
    const prose = formatAnswers(
      [
        { prompt: 'A?', options: [] },
        { prompt: 'B?', options: [] },
      ],
      [['one', 'two'], ['three']],
    );
    expect(prose).toContain('"A?" = "one, two"');
    expect(prose).toContain('"B?" = "three"');
    expect(prose).toMatch(/continue with the user's answers/i);
  });
});
