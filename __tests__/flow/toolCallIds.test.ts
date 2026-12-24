/**
 * Every tool call of a conversation has an id of its own. Model servers may
 * count their calls from zero again in every reply, or send no id at all.
 */
import type { FlujoChatMessage } from '@/shared/types/chat';
import { createReplyToolCallIds, withOwnToolCallIds } from '@/backend/execution/flow/toolCallIds';

const call = (id: string, name = 'lookup') => ({ id, type: 'function' as const, function: { name, arguments: '{}' } });
const asks = (id: string, callIds: string[], extra: Partial<FlujoChatMessage> = {}) =>
  ({ id, role: 'assistant', timestamp: 1, content: '', tool_calls: callIds.map(callId => call(callId)), ...extra }) as FlujoChatMessage;
const answers = (id: string, callId: string) =>
  ({ id, role: 'tool', timestamp: 2, content: id, tool_call_id: callId }) as FlujoChatMessage;
const callIds = (messages: FlujoChatMessage[]) => messages.flatMap(message => (message.tool_calls ?? []).map(({ id }) => id));
const answered = (messages: FlujoChatMessage[]) =>
  Object.fromEntries(messages.flatMap(message => message.role === 'tool' ? [[message.id, message.tool_call_id]] : []));

describe('a new reply', () => {
  it.each([
    ['keeps an id nobody used', 'toolu_01Ab', ['call_0'], 'toolu_01Ab'],
    ['counts on from a taken number', 'call_0', ['call_0', 'call_1'], 'call_2'],
    ['keeps the form some servers read back', 'functions.run:0', ['functions.run:0'], 'functions.run:1'],
    ['keeps leading zeros', 'id009', ['id009'], 'id010'],
    ['adds a number where there is none', 'lookup', ['lookup'], 'lookup_2'],
    ['copes with a very long number', '99999999999999999999', ['99999999999999999999'], '999999999991000000000'],
    ['names a call that came without an id', '', [], 'call_0'],
  ])('%s', (_case, sent, used, own) => {
    expect(createReplyToolCallIds([asks('earlier', used)]).finished([call(sent)])).toEqual([call(own)]);
  });

  it('tells apart calls of one reply that share an id', () => {
    expect(createReplyToolCallIds([]).finished([call('call_0', 'a'), call('call_0', 'b')]).map(({ id }) => id)).toEqual(['call_0', 'call_1']);
  });

  it('gives the live pieces and the finished call the same id', () => {
    const ids = createReplyToolCallIds([asks('earlier', ['call_0'])]);
    const live = [[0, 'call_0'], [1, 'call_0'], [0, 'call_0'], [0, undefined]].map(([index, id]) =>
      ids.delta({ messageId: 'draft', toolCallDelta: { index: index as number, ...(id ? { id: id as string } : {}) } }).toolCallDelta?.id);
    expect(live).toEqual(['call_1', 'call_2', 'call_1', undefined]);
    expect(ids.finished([call('call_0', 'a'), call('call_0', 'b')], 'draft').map(({ id }) => id)).toEqual(['call_1', 'call_2']);
  });
});

describe('a saved or sent history', () => {
  it('leaves a history without repeated ids as it is', () => {
    const messages = [asks('a', ['call_0', 'call_1']), answers('r1', 'call_1'), answers('r0', 'call_0')];
    expect(withOwnToolCallIds(messages)).toBe(messages);
  });

  it('keeps earlier ids, renames later ones with their results, and never takes an id used further on', () => {
    const messages = [
      asks('a', ['call_0']), answers('first', 'call_0'),
      asks('b', ['call_0'], { mcpToolCalls: { call_0: { serverName: 'files', toolName: 'read' } } }), answers('second', 'call_0'),
      asks('c', ['call_1']), answers('third', 'call_1'),
    ];
    const owned = withOwnToolCallIds(messages);
    expect(callIds(owned)).toEqual(['call_0', 'call_2', 'call_1']);
    expect(answered(owned)).toEqual({ first: 'call_0', second: 'call_2', third: 'call_1' });
    expect(owned[2].mcpToolCalls).toEqual({ call_2: { serverName: 'files', toolName: 'read' } });
    expect(messages[2].tool_calls?.[0].id).toBe('call_0');
    expect(withOwnToolCallIds(owned)).toBe(owned);
  });

  it('gives a result to the latest open call, so a call that lost its answer stays unanswered', () => {
    const owned = withOwnToolCallIds([
      asks('a', ['call_0']), answers('first', 'call_0'), asks('lost', ['call_0']),
      asks('c', ['call_0', 'call_0']), answers('left', 'call_0'), answers('right', 'call_0'), answers('right again', 'call_0'),
    ]);
    expect(callIds(owned)).toEqual(['call_0', 'call_1', 'call_2', 'call_3']);
    expect(answered(owned)).toEqual({ first: 'call_0', left: 'call_2', right: 'call_3', 'right again': 'call_3' });
  });

  it('gives a call its own id when a result without a call holds it', () => {
    const owned = withOwnToolCallIds([answers('left over', 'call_0'), asks('lost', ['call_0'])]);
    expect(callIds(owned)).toEqual(['call_1']);
    expect(answered(owned)).toEqual({ 'left over': 'call_0' });
  });

  it('does not touch a message its provider signed', () => {
    const signed = { providerMetadata: { geminiInteraction: {} } } as unknown as Partial<FlujoChatMessage>;
    const messages = [asks('a', ['call_0']), answers('first', 'call_0'), asks('b', ['call_0'], signed), answers('second', 'call_0')];
    expect(withOwnToolCallIds(messages)).toBe(messages);
  });
});
