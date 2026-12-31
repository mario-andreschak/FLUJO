/** #1419: the rules that decide whether a hand-off to Finish came without an answer. */
import type { FlujoChatMessage } from '@/shared/types/chat';
import { answerFromHandoffArguments, finalAnswerOfTurn, lacksFinishAnswer, latestTurnHasNoAnswer, markNoAnswer } from '@/backend/execution/flow/finishAnswer';

const call = (args: string) => ({ id: 'call_1', type: 'function' as const, function: { name: 'handoff_to_finish_node', arguments: args } });
const message = (fields: Partial<FlujoChatMessage>): FlujoChatMessage =>
  ({ id: `m${Math.random()}`, timestamp: 1, role: 'assistant', content: '', ...fields }) as FlujoChatMessage;

describe('answerFromHandoffArguments', () => {
  it('takes answer text the model put into the hand-off call', () => {
    expect(answerFromHandoffArguments([call('{"answer":"  Open 8 to 18. "}')])).toBe('Open 8 to 18.');
    expect(answerFromHandoffArguments([call('{}'), call('{"message":"Open 8 to 18."}')])).toBe('Open 8 to 18.');
  });

  it('ignores calls without answer text, other arguments and broken JSON', () => {
    expect(answerFromHandoffArguments([call('{}')])).toBeUndefined();
    expect(answerFromHandoffArguments([call('{"status":"done"}')])).toBeUndefined();
    expect(answerFromHandoffArguments([call('{"answer":"   "}')])).toBeUndefined();
    expect(answerFromHandoffArguments([call('{"answer":')])).toBeUndefined();
    expect(answerFromHandoffArguments([call('["Open 8 to 18."]')])).toBeUndefined();
  });
});

describe('lacksFinishAnswer', () => {
  const user = message({ role: 'user', content: 'When are you open?' });
  const handoff = message({ content: null, tool_calls: [call('{}')] });

  it('is true when neither the reply nor the hand-off turn has text', () => {
    expect(lacksFinishAnswer('', handoff, [user, handoff])).toBe(true);
    expect(lacksFinishAnswer(undefined, handoff, [user, handoff])).toBe(true);
    expect(lacksFinishAnswer('  \n', undefined, [user])).toBe(true);
  });

  it('is false when the reply or the hand-off turn has text', () => {
    expect(lacksFinishAnswer('Open 8 to 18.', handoff, [user, handoff])).toBe(false);
    const spoken = message({ content: 'Open 8 to 18.', tool_calls: [call('{}')] });
    expect(lacksFinishAnswer('', spoken, [user, spoken])).toBe(false);
  });

  it('is false when the model produced media since the person asked, and ignores older turns', () => {
    const picture = message({ media: [{ type: 'image', url: 'flujo://run/image/1' }] });
    expect(lacksFinishAnswer('', handoff, [user, picture, handoff])).toBe(false);
    expect(lacksFinishAnswer('', handoff, [picture, user, handoff])).toBe(true);
  });
});

describe('markNoAnswer and latestTurnHasNoAnswer', () => {
  it('marks the step\'s empty reply of the latest turn only', () => {
    const user = message({ role: 'user', content: 'When are you open?' });
    const handoff = message({ content: null, tool_calls: [call('{}')], processNodeId: 'process' });
    const silent = message({ content: '', processNodeId: 'process' });
    const messages = [user, handoff, silent];

    expect(latestTurnHasNoAnswer(messages)).toBe(false);
    const marked = markNoAnswer(messages, 'process');
    expect(marked).toMatchObject({ id: silent.id, noAnswer: true });
    expect(messages[2]).toBe(marked);
    expect(messages[2]).not.toBe(silent);
    expect(handoff.noAnswer).toBeUndefined();
    expect(latestTurnHasNoAnswer(messages)).toBe(true);
    expect(latestTurnHasNoAnswer([...messages, message({ role: 'user', content: 'Hello?' })])).toBe(false);
  });

  it('never marks a reply that has text, media, a length cut-off, or one from another step', () => {
    const answered = message({ content: 'Open 8 to 18.', processNodeId: 'process' });
    expect(markNoAnswer([answered], 'process')).toBeUndefined();
    expect(answered.noAnswer).toBeUndefined();
    const cutOff = message({ content: '', cutOff: 'length', processNodeId: 'process' });
    expect(markNoAnswer([cutOff], 'process')).toBeUndefined();
    const picture = message({ content: '', media: [{ type: 'image', url: 'flujo://run/image/1' }], processNodeId: 'process' });
    expect(markNoAnswer([picture], 'process')).toBeUndefined();
    const other = message({ content: '', processNodeId: 'other' });
    expect(markNoAnswer([other], 'process')).toBeUndefined();
    expect(other.noAnswer).toBeUndefined();
  });
});

describe('finalAnswerOfTurn', () => {
  const named = (name: string, args = '{}', id = name) => ({ ...call(args), id, function: { name, arguments: args } });
  const answered = (id: string, content: string, more: Partial<FlujoChatMessage> = {}) => message({ role: 'tool', tool_call_id: id, content, ...more } as Partial<FlujoChatMessage>);
  const result = answered('call_1', '{"status":"Handoff processed","targetNodeId":"f"}');
  const toWriter = message({ content: 'I pass this on.', tool_calls: [named('handoff_to_writer')], processNodeId: 'planner' });
  const writerResult = answered('handoff_to_writer', '{"status":"Handoff processed","targetNodeId":"w"}');
  const hours = answered('opening_hours', '8-18');
  const toFinish = (content: string | null, args = '{}') => message({ content, tool_calls: [call(args)], processNodeId: 'writer' });
  const targets = { f: 'finish', w: 'process' };

  it('is the text or media written with the hand-off that ended the run, or in a message of its own', () => {
    const together = toFinish('Open 8 to 18.');
    expect(finalAnswerOfTurn([together, result])).toBe(together);
    const alone = message({ content: 'Open 8 to 18.' });
    expect(finalAnswerOfTurn([alone, toFinish(null), result])).toBe(alone);
    const picture = message({ media: [{ type: 'image', url: 'flujo://run/image/1' }], tool_calls: [call('{}')] });
    expect(finalAnswerOfTurn([picture, result])).toBe(picture);
  });

  it('is never text beside an ordinary tool call, nor from inside a subflow', () => {
    const checking = message({ content: 'Let me check ...', tool_calls: [named('opening_hours')] });
    expect(finalAnswerOfTurn([checking, hours])).toBeUndefined();
    expect(finalAnswerOfTurn([checking, hours, toFinish(null), result])).toBeUndefined();
    expect(finalAnswerOfTurn([message({ content: 'Inside.', depth: 1 })])).toBeUndefined();
  });

  it('is the text beside the hand-off that was taken, whatever else that message called', () => {
    const both = message({ content: 'Open 8 to 18.', tool_calls: [named('opening_hours'), call('{}')] });
    expect(finalAnswerOfTurn([both, hours, result])).toBe(both);
    expect(finalAnswerOfTurn([both, hours])).toBeUndefined();
    const sameId = message({ content: 'Let me check ...', tool_calls: [named('opening_hours', '{}', 'call_1')] });
    expect(finalAnswerOfTurn([sameId, answered('call_1', '8-18'), both, hours, result])).toBe(both);
    expect(finalAnswerOfTurn([both, hours, answered('call_1', 'The "prompt" argument is empty.', { refusedHandoff: true })])).toBeUndefined();
    expect(finalAnswerOfTurn([both, hours, answered('call_1', '{"status":"Not executed"}')])).toBeUndefined();
    const inArguments = message({ content: null, tool_calls: [named('opening_hours', '{"text":"today"}'), call('{"answer":"Open 8 to 18."}')] });
    expect(finalAnswerOfTurn([inArguments, hours, result], targets)).toMatchObject({ content: 'Open 8 to 18.' });
  });

  it('is the last step\'s answer in a flow of two steps, and none when that step says nothing', () => {
    const last = toFinish('Open 8 to 18.');
    expect(finalAnswerOfTurn([toWriter, writerResult, last, result])).toBe(last);
    expect(finalAnswerOfTurn([toWriter, writerResult, toFinish(null), result])).toBeUndefined();
    expect(finalAnswerOfTurn([toWriter, writerResult, message({ content: '', processNodeId: 'writer' })])).toBeUndefined();
  });

  it('is an answer only in the arguments: the message the run made of it, or the arguments themselves', () => {
    const handoff = toFinish(null, '{"answer":"Open 8 to 18."}');
    const made = message({ content: 'Open 8 to 18.' });
    expect(finalAnswerOfTurn([handoff, result, made])).toBe(made);
    expect(finalAnswerOfTurn([handoff, result], targets)).toMatchObject({ content: 'Open 8 to 18.', processNodeId: 'writer' });
    expect(finalAnswerOfTurn([handoff, result])).toBeUndefined();
    const brief = message({ content: null, tool_calls: [named('handoff_to_writer', '{"prompt":"Write it."}')] });
    expect(finalAnswerOfTurn([brief, writerResult], targets)).toBeUndefined();
  });

  it('is none when nothing was written, or when the run marked that, whatever an earlier step wrote', () => {
    expect(finalAnswerOfTurn([])).toBeUndefined();
    expect(finalAnswerOfTurn([toFinish(null), result], targets)).toBeUndefined();
    expect(finalAnswerOfTurn([message({ content: 'Plan.' }), toFinish(null), result, message({ content: '', noAnswer: true })])).toBeUndefined();
  });
});
