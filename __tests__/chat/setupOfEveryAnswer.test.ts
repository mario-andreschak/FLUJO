/** Whatever a person changes, sends, deletes or restarts, and when: each answer has the setup that counted when it started. */
import * as fc from 'fast-check';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import type { AnsweredBy, ChatSetup } from '@/shared/types/chatPage';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(600_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  for (const id of ['one', 'two', 'three']) await chats.connectAi(id);
  await chats.saveAgent('first', 'one', 'I am the first agent.');
});
afterAll(() => chats.stop());

type Answerer = { kind: 'ai' | 'agent'; id: string };
type Step =
  | { do: 'change'; change: { answerer?: Answerer; instructions?: string | null; level?: ChatSetup['level']; options?: { effort: string } | null } }
  | { do: 'send' | 'sendAndChange' | 'restart' | 'deleteAgent' | 'editAgent' | 'disconnectAi' };

const change = fc.record({
  answerer: fc.oneof(
    fc.constantFrom('one', 'two', 'three').map(id => ({ kind: 'ai' as const, id })),
    fc.constantFrom('poet', 'cook').map(id => ({ kind: 'agent' as const, id })),
  ),
  instructions: fc.constantFrom('Rhyme.', 'Be brief.', null),
  level: fc.constantFrom('ask' as const, 'matters' as const, 'never' as const),
  options: fc.constantFrom({ effort: 'high' }, { effort: 'low' }, null),
}, { requiredKeys: [] }).filter(value => Object.keys(value).length > 0);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: change.map(value => ({ do: 'change' as const, change: value })) },
  { weight: 4, arbitrary: fc.constant({ do: 'send' as const }) },
  { weight: 2, arbitrary: fc.constant({ do: 'sendAndChange' as const }) },
  { weight: 1, arbitrary: fc.constantFrom('restart' as const, 'deleteAgent' as const, 'editAgent' as const, 'disconnectAi' as const).map(what => ({ do: what })) },
);

/** What a record must say, as far as it does not depend on where this FLUJO runs. */
const essence = ({ kind, id, level, version, instructions, options }: AnsweredBy) =>
  ({ kind, id, level, version, instructions, effort: options?.effort });
const expected = ({ answerer, level, options }: ChatSetup) =>
  ({ kind: answerer.kind, id: answerer.id, level, effort: answerer.kind === 'ai' ? options?.effort : undefined });

it('holds in every order', async () => {
  let round = 0;
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ step, during: change }), { minLength: 3, maxLength: 12 }), async steps => {
    const chat = `order-${++round}`;
    const text = { poet: 1, cook: 1 };
    for (const id of ['poet', 'cook'] as const) await chats.saveAgent(id, 'two', `I am the ${id}, version 1.`);
    if (!(await modelService.loadModels()).some(({ id }) => id === 'three')) await chats.connectAi('three');
    await chats.newChat(chat);
    let isThreeGone = false;
    let refused = 0;
    let counts = await chats.setup(chat, { answerer: { kind: 'ai', id: 'one' } });
    const answered: Array<{ setup: ReturnType<typeof expected>; told: string }> = [];
    const apply = async (wanted: typeof counts | Record<string, unknown>) => {
      const response = await chats.changeSetup(chat, wanted);
      const { answerer } = wanted as { answerer?: Answerer };
      if (answerer?.kind === 'agent' && !await flowService.getFlow(answerer.id) && counts.answerer.id !== answerer.id) {
        expect(response.status).toBe(404);
        return;
      }
      if (isThreeGone && answerer?.id === 'three' && counts.answerer.id !== 'three') {
        expect(response.status).toBe(404);
        return;
      }
      expect(response.status).toBe(200);
      const { setup } = await response.json() as { setup: ChatSetup };
      for (const [part, value] of Object.entries(wanted)) {
        if (part === 'options' && setup.answerer.kind === 'agent') continue;
        if (value === null) expect(setup).not.toHaveProperty(part);
        else expect(setup).toMatchObject({ [part]: value });
      }
      expect((await chats.read(chat)).setup).toEqual(setup);
      counts = setup;
    };

    for (const { step: next, during } of steps) {
      if (next.do === 'change') await apply(next.change);
      else if (next.do === 'restart') await chats.restart(chat);
      else if (next.do === 'deleteAgent') await flowService.deleteFlow('poet');
      else if (next.do === 'editAgent') await chats.saveAgent('cook', 'two', `I am the cook, version ${++text.cook}.`);
      else if (next.do === 'disconnectAi') {
        if (!isThreeGone) await modelService.deleteModel('three');
        isThreeGone = true;
      } else if (isThreeGone && counts.answerer.id === 'three') {
        expect((await chats.read(chat)).setup.missing).toMatchObject({ kind: 'ai', name: 'AI three' });
        expect((await chats.send(chat, 'Is somebody there?')).ok).toBe(false);
        await chats.settle();
        refused++;
      } else {
        const started = expected(counts);
        const asked = chats.asked.length;
        chats.holdAnswers();
        const answer = chats.send(chat, `Question ${answered.length + 1}`);
        await waitUntil(() => chats.asked.length > asked, { timeoutMs: 20_000, waitingFor: 'the AI to be asked' });
        if (next.do === 'sendAndChange') await apply(during);
        chats.letAnswer();
        expect((await answer).status).toBe(200);
        await chats.settle();
        answered.push({ setup: started, told: chats.asked.at(-1)!.said });
      }
      const { messages } = await chats.read(chat);
      const records = messages.flatMap(({ answeredBy }) => answeredBy ? [answeredBy] : []);
      expect(records.map(record => essence(record))).toEqual(answered.map(({ setup }) => expect.objectContaining(setup)));
      expect(messages).toHaveLength(answered.length * 2 + refused);
    }
  }), { numRuns: 15 });
});
