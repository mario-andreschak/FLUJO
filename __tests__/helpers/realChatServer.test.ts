import { RealChatServer } from './realChatServer';
import { waitUntil } from './waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
const { setTimeout: ownTimeout } = globalThis;

beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());

/** Work of the FLUJO that runs now, again and again, as its every-minute upkeep. */
function upkeep(): () => number {
  let times = 0;
  flujo.withApps(() => { setInterval(() => { times += 1; }, 5); });
  return () => times;
}

it('ends the timers of a FLUJO with it', async () => {
  const ended = upkeep();
  await waitUntil(() => ended() > 1, { waitingFor: 'the upkeep to run' });
  await flujo.restart();
  const last = ended();
  const next = upkeep();
  await waitUntil(() => next() > 5, { waitingFor: 'the upkeep of the next FLUJO to run' });
  expect(ended()).toBe(last);
});

it('refuses to go on when something took its timers away', async () => {
  const { setTimeout: watched } = globalThis;
  globalThis.setTimeout = ownTimeout;
  await expect(flujo.restart()).rejects.toThrow('Something replaced `setTimeout` after FLUJO had started');
  globalThis.setTimeout = watched;
  await flujo.restart();
});
