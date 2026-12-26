/** What an agent with memory saves of a message is written in few pieces (#2132). FLUJO may be killed between any two of their files. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(240_000);

const EVERY = 3;
const jim = chatWithJim();
const never = () => new Promise<never>(() => undefined);

/** Lets `many` files of agents with memory get their name. Then nothing gets one any more, as if FLUJO were gone. */
function goneAfter(many: number): { isGone: () => boolean; stop: () => void } {
  const rename = fs.rename.bind(fs);
  let left = many;
  const renames = jest.spyOn(fs, 'rename').mockImplementation((from, to) => {
    const isOfAgent = /^(persona|behavior)/.test(path.relative(jim.flujo.inDb(), String(to)));
    if (left < 0 || (isOfAgent && (left -= 1) < 0)) return never();
    return rename(from, to);
  });
  return { isGone: () => left < 0, stop: () => { renames.mockRestore(); } };
}

it('answers each message once, wherever FLUJO was killed meanwhile', async () => {
  jim.chat = 'killed';
  jim.setup = jim.setups.queue;
  const talk: string[] = [];
  let kills = 0;
  for (let hasKilled = true; hasKilled; kills += EVERY) {
    const flujo = goneAfter(kills);
    let isDone = false;
    void jim.send(`message-${kills}`).then(() => jim.isDone()).then(() => { isDone = true; }, () => undefined);
    await waitUntil(() => flujo.isGone() || isDone, { waitingFor: 'FLUJO to be killed or Jim to be done' });
    hasKilled = flujo.isGone();
    flujo.stop();
    if (hasKilled) await jim.flujo.restart();
    await jim.isDone();

    talk.push(`message-${kills} for Jim`, 'Done.');
    const { messages, outbox } = await jim.open();
    expect(messages.filter(({ flujoNotice }) => !flujoNotice).map(({ content }) => content)).toEqual(talk);
    expect(outbox).toEqual([]);
    const works = await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id);
    expect(new Set(works.map(({ state }) => state))).toEqual(new Set(['completed']));
    expect(works.filter(({ admission }) => admission.kind === 'interactive_chat')).toHaveLength(talk.length / 2);
  }
  expect(kills).toBeGreaterThan(EVERY);
});
