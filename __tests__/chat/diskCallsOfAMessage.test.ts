/** An agent with memory asks for each thing it saves whether it still holds the right to work. That may not cost a message thousands of calls to the disk again (#2132). */
import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const notCounted = new AsyncLocalStorage<boolean>();
const HANDLE_ACTS = ['appendFile', 'close', 'datasync', 'read', 'readFile', 'stat', 'sync', 'truncate', 'write', 'writeFile', 'writev'] as const;
type Act = (...what: unknown[]) => unknown;

function countDiskCalls(): { count: () => number; stop: () => void } {
  let calls = 0;
  const real = { ...fs } as unknown as Record<string, Act>;
  const count = () => { if (!notCounted.getStore()) calls += 1; };
  for (const [name, act] of Object.entries(real)) {
    if (typeof act !== 'function' || name === 'watch') continue;
    Object.assign(fs, { [name]: async (...what: unknown[]) => {
      count();
      const answer = await act(...what);
      if (name !== 'open') return answer;
      const handle = answer as Record<string, Act>;
      for (const one of HANDLE_ACTS) {
        const go = handle[one].bind(handle);
        handle[one] = (...args) => { count(); return go(...args); };
      }
      return handle;
    } });
  }
  return { count: () => calls, stop: () => { Object.assign(fs, real); } };
}

const isAnswered = () => notCounted.run(true, () => jim.flujo.rest());
const hasPutItsWorkAway = () => notCounted.run(true, () => waitUntil(async () =>
  (await jim.dispatcher().listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running'), { waitingFor: 'Jim to write down what he keeps' }));

it('answers with less than half of the calls it took, and puts its work away with few more', async () => {
  jim.chat = 'counted';
  jim.setup = jim.setups.queue;
  await jim.send('first');
  await jim.isDone();
  const disk = countDiskCalls();
  try {
    await jim.send('second');
    await isAnswered();
    const untilAnswered = disk.count();
    await hasPutItsWorkAway();
    expect({ untilAnswered: untilAnswered < 3_000, inAll: disk.count() < 7_500 }).toEqual({ untilAnswered: true, inAll: true });
  } finally { disk.stop(); }
  expect(await jim.said()).toEqual(['first', 'second']);
});
