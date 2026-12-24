import {
  registerPendingQuestion, resolvePendingQuestion, declinePendingQuestion, clearPendingQuestions,
  listPendingQuestions, InvalidQuestionAnswerError,
} from '@/backend/services/questionRegistry';
import {
  registerPendingElicitation, resolveElicitation, resolveConversationElicitation,
  clearAllElicitations, clearPendingElicitations, listPendingElicitations, InvalidElicitationResponseError,
} from '@/backend/services/mcp/elicitationRegistry';
import { runWithWorkspace } from '@/utils/workspace';

const emit = jest.fn();
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { emitterFor: () => emit },
}));

const questions = [{ prompt: 'Choose a color', options: ['Red', 'Blue'], custom: false }];
const form = (conversationId: string) => ({ conversationId, message: 'Name and amount', requestedSchema: {
  type: 'object', properties: { name: { type: 'string', minLength: 1 }, amount: { type: 'integer', minimum: 1 } },
  required: ['name', 'amount'], additionalProperties: false,
} });

afterEach(() => {
  for (const workspace of [undefined, 'input-a', 'input-b']) runWithWorkspace(workspace, () => {
    clearPendingQuestions('input-one'); clearPendingQuestions('input-two'); clearAllElicitations();
  });
  jest.useRealTimers();
  emit.mockClear();
});

it('rejects malformed question cardinality and labels without releasing its mailbox', async () => {
  const pending = registerPendingQuestion('input-one', 'question-1', questions);
  for (const answers of [[], [[]], [['Red', 'Blue']], [['unoffered']]]) {
    expect(() => resolvePendingQuestion('input-one', 'question-1', answers)).toThrow(InvalidQuestionAnswerError);
    expect(listPendingQuestions('input-one')).toHaveLength(1);
  }
  const snapshot = listPendingQuestions('input-one');
  snapshot[0].questions[0].options[0] = 'mutated';
  expect(resolvePendingQuestion('input-two', 'question-1', [['Red']])).toBe(false);
  expect(resolvePendingQuestion('input-one', 'question-1', [['Red']])).toBe(true);
  await expect(pending).resolves.toEqual({ action: 'answer', answers: [['Red']] });
  expect(emit).toHaveBeenLastCalledWith({ type: 'run:question_resolved', questionId: 'question-1', action: 'answer' });
  expect(resolvePendingQuestion('input-one', 'question-1', [['Red']])).toBe(false);
});

it('keeps same-named workspace and conversation mailboxes isolated during Stop', async () => {
  const first = runWithWorkspace('input-a', () => registerPendingQuestion('input-one', 'same', questions));
  const second = runWithWorkspace('input-b', () => registerPendingQuestion('input-one', 'same', questions));
  const sibling = runWithWorkspace('input-a', () => registerPendingQuestion('input-two', 'same', questions));
  runWithWorkspace('input-a', () => clearPendingQuestions('input-one'));
  await expect(first).resolves.toEqual({ action: 'decline' });
  expect(runWithWorkspace('input-a', () => listPendingQuestions('input-two'))).toHaveLength(1);
  expect(runWithWorkspace('input-b', () => listPendingQuestions('input-one'))).toHaveLength(1);
  runWithWorkspace('input-b', () => declinePendingQuestion('input-one', 'same'));
  runWithWorkspace('input-a', () => declinePendingQuestion('input-two', 'same'));
  await Promise.all([second, sibling]);
});

it('ends only the wait of a run that ends, and takes no answer for it', async () => {
  const run = new AbortController();
  const own = registerPendingQuestion('input-one', 'own', questions, { signal: run.signal });
  const sibling = registerPendingQuestion('input-two', 'sibling', questions);
  run.abort(new Error('The run ended.'));
  await expect(own).rejects.toThrow('The run ended.');
  expect(resolvePendingQuestion('input-one', 'own', [['Red']])).toBe(false);
  expect(emit).not.toHaveBeenCalled();
  expect(listPendingQuestions('input-two')).toHaveLength(1);
  declinePendingQuestion('input-two', 'sibling');
  await sibling;
});

it('refuses duplicate questions without replacing the owner and takes questions of any length', async () => {
  const pending = registerPendingQuestion('input-one', 'unique', questions);
  expect(() => registerPendingQuestion('input-one', 'unique', questions)).toThrow(/duplicate/i);
  const long = registerPendingQuestion('input-one', 'long', [{ prompt: 'x'.repeat(400_000), options: ['x'] }]);
  declinePendingQuestion('input-one', 'unique'); await pending;
  declinePendingQuestion('input-one', 'long'); await long;
});

it('validates the captured schema and cannot resolve another conversation or unbound authorization', async () => {
  const metadata = form('input-one');
  const pending = registerPendingElicitation('form-1', metadata);
  metadata.requestedSchema.required = [];
  const [snapshot] = listPendingElicitations('input-one');
  if (snapshot.mode !== 'form') throw new Error('Expected a form elicitation');
  snapshot.requestedSchema.required = [];
  expect(resolveConversationElicitation('input-two', 'form-1', { action: 'accept', content: { name: 'A', amount: 2 } })).toBe(false);
  expect(resolveElicitation('form-1', { action: 'accept', content: { name: 'A', amount: 2 } })).toBe(false);
  expect(() => resolveConversationElicitation('input-one', 'form-1', { action: 'accept', content: { name: 'A' } })).toThrow(InvalidElicitationResponseError);
  expect(() => resolveConversationElicitation('input-one', 'form-1', { action: 'accept', content: { name: 'A', amount: 0 } })).toThrow(InvalidElicitationResponseError);
  expect(listPendingElicitations('input-one')).toHaveLength(1);
  expect(resolveConversationElicitation('input-one', 'form-1', { action: 'accept', content: { name: 'A', amount: 2 } })).toBe(true);
  await expect(pending).resolves.toEqual({ action: 'accept', content: { name: 'A', amount: 2 } });
  expect(emit).toHaveBeenLastCalledWith({ type: 'run:elicitation_resolved', elicitationId: 'form-1', action: 'accept' });
});

it('Stop releases only its bound form and retains sibling and unbound authorization mailboxes', async () => {
  const own = registerPendingElicitation('same', form('input-one'));
  const sibling = registerPendingElicitation('same', form('input-two'));
  const authorization = registerPendingElicitation('same');
  clearPendingElicitations('input-one');
  await expect(own).resolves.toEqual({ action: 'cancel' });
  expect(listPendingElicitations('input-two')).toHaveLength(1);
  expect(resolveConversationElicitation('input-one', 'same', { action: 'cancel' })).toBe(false);
  expect(resolveElicitation('same', { action: 'accept' })).toBe(true);
  await expect(authorization).resolves.toEqual({ action: 'accept' });
  clearPendingElicitations('input-two'); await sibling;
});

it('keeps questions and forms answerable after six hours', async () => {
  jest.useFakeTimers();
  const question = registerPendingQuestion('input-one', 'question-1', questions);
  const formAnswer = registerPendingElicitation('form-1', form('input-one'));

  jest.advanceTimersByTime(6 * 60 * 60 * 1000);

  expect(listPendingQuestions('input-one').map(input => input.questionId)).toEqual(['question-1']);
  expect(listPendingElicitations('input-one').map(input => input.elicitationId)).toEqual(['form-1']);
  expect(resolvePendingQuestion('input-one', 'question-1', [['Red']])).toBe(true);
  expect(resolveConversationElicitation('input-one', 'form-1', {
    action: 'accept',
    content: { name: 'A', amount: 2 },
  })).toBe(true);
  await expect(question).resolves.toEqual({ action: 'answer', answers: [['Red']] });
  await expect(formAnswer).resolves.toEqual({ action: 'accept', content: { name: 'A', amount: 2 } });
});
