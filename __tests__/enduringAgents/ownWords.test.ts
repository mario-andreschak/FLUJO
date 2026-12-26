/** Only what the person wrote themselves is theirs: not what stands in a page, a mail, a file or the message of another agent. */
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { saidByPerson, sentencesWith } from '@/backend/services/enduringAgents/ownWords';
import { getPersonaActivity } from '@/backend/services/enduringAgents/store';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';

jest.mock('@/backend/execution/flow/conversationIndex', () => ({ openConversationIndex: jest.fn() }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationStateReadOnly: jest.fn() }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ getPersonaActivity: jest.fn() }));
jest.mock('@/backend/services/scheduler', () => ({
  getSchedulerService: () => ({ get: async (id: string) => (id === 'news' ? { prompt: 'Read my mail. Remember: Anna is on holiday.' } : null) }),
}));

const FACT = 'Anna\'s invoices always go to Peter.';

it.each([
  [`Remember: ${FACT}`, 'anna’s invoices always go to peter', FACT],
  [`Hello! Please remember that ${FACT} Thank you.`, 'Anna\'s invoices always go to Peter', `Please remember that ${FACT}`],
  ['Merk dir:\n„Rechnungen an Peter“', 'Rechnungen an Peter', '„Rechnungen an Peter“'],
  ['记住：发票都给彼得。', '发票都给彼得', '发票都给彼得。'],
  ['Remember: call me at 10:30 tomorrow.', 'call me at 10:30', 'call me at 10:30 tomorrow.'],
  ['Please do not pay Bob.', 'pay Bob', 'Please do not pay Bob.'],
  ['Remember: never do this: pay Bob.', 'pay Bob', 'never do this: pay Bob.'],
  ['We have a holiday.', 'day', undefined],
  [FACT, 'Peter always', undefined],
  [FACT, '...', undefined],
])('finds in %j the words %j as %j', (text, words, found) => {
  expect(sentencesWith(words, text)).toBe(found);
});

const at = { personaId: 'ada', activityId: 'work', conversationId: 'chat' };
function talk(messages: object[], { source = { kind: 'chat' }, automation }: { source?: object; automation?: string } = {}) {
  jest.mocked(getPersonaActivity).mockResolvedValue({ source } as never);
  jest.mocked(loadConversationStateReadOnly).mockResolvedValue({ messages: messages.map((message) => ({ role: 'user', ...message })) } as never);
  jest.mocked(openConversationIndex).mockResolvedValue({ get: () => ({ plannedExecutionId: automation }) } as never);
}

it('takes what the person wrote in this chat, also earlier in it', async () => {
  talk([{ content: FACT }, { role: 'assistant', content: 'Fine.' }, { content: [{ type: 'text', text: 'Remember that!' }] }]);
  expect(await saidByPerson(FACT, at)).toBe(FACT);
  expect(await saidByPerson('Remember that', at)).toBe('Remember that!');
});

it.each([
  ['a page or a mail', { role: 'tool', content: FACT }],
  ['the answer of the agent', { role: 'assistant', content: FACT }],
  ['a file sent with the message', { content: `See the file.\n${FACT}`, written: 'See the file.' }],
  ['another agent', { content: FACT, agentMessage: { senderConversationId: 'other' } }],
  ['an event', { content: FACT, triggerEvent: { executionId: 'mail' } }],
  ['a summary', { content: `${COMPACTION_SUMMARY_MARKER}\n${FACT}` }],
])('does not take the words of %s for those of the person', async (_from, message) => {
  talk([{ content: 'Look into it.' }, message]);
  expect(await saidByPerson(FACT, at)).toBeUndefined();
});

it('takes from an automation its message, and not what came with the start', async () => {
  talk([{ content: `Read my mail. Remember: Anna is on holiday.\n{"mail":"${FACT}"}` }], { source: { kind: 'trigger', sourceId: 'news:2' }, automation: 'news' });
  expect(await saidByPerson('Anna is on holiday', at)).toBe('Anna is on holiday.');
  expect(await saidByPerson(FACT, at)).toBeUndefined();
  talk([{ content: `{"mail":"${FACT}"}` }, { content: 'Remember: Ben is back.' }], { automation: 'news' });
  expect(await saidByPerson('Ben is back', at)).toBe('Ben is back.');
  expect(await saidByPerson(FACT, at)).toBeUndefined();
});

it('takes nothing from work nobody wrote a message for', async () => {
  talk([{ content: FACT }], { source: { kind: 'assignment', sourceId: 'task' } });
  expect(await saidByPerson(FACT, at)).toBeUndefined();
});
