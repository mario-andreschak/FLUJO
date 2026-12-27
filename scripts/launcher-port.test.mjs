import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';
import { isPortFree, launcherPort, nextFreePort } from '../bin/launcher-port.mjs';

for (const [input, expected] of [['1', '1'], ['4200', '4200'], ['65535', '65535'], ['004200', '4200']]) {
  test(`canonical launcher port ${input}`, () => assert.equal(launcherPort(input), expected));
}

for (const [label, input] of [
  ['empty', ''], ['zero', '0'], ['above range', '65536'], ['negative', '-1'],
  ['fraction', '4200.5'], ['exponent', '42e2'], ['hexadecimal', '0x1068'],
  ['leading space', ' 4200'], ['trailing space', '4200 '], ['line feed', '4200\n'],
  ['carriage return', '4200\r'], ['non-ASCII digits', '４２００'],
  ['separator', '4200&echo marker'], ['pipe', '4200|echo marker'],
  ['expansion', '4200%USERNAME%'], ['delayed expansion', '4200!USERNAME!'],
  ['quote', '4200"'], ['escape', '4200^'], ['overflow', '9'.repeat(400)],
  ['missing', undefined], ['null', null], ['number', 4200],
]) {
  test(`reject launcher port ${label}`, () => assert.throws(() => launcherPort(input), /Invalid FLUJO port/));
}

test('the next free port skips the ones other programs hold', async () => {
  const held = new Set([4200, 4201]);
  const isFree = async (port) => !held.has(port);
  assert.equal(await nextFreePort('4200', { isFree }), '4202');
  assert.equal(await nextFreePort('4300', { isFree }), '4300');
  assert.equal(await nextFreePort('4200', { isFree: async (port) => port > 4900 }), '4901');
  assert.equal(await nextFreePort('65535', { isFree: async (port) => port === 3000 }), '3000');
  await assert.rejects(nextFreePort('65535', { isFree: async () => false }), /No free port/);
});

test('a port only the administrator may open is not held by another program', { skip: process.platform === 'win32' && 'Windows has no such ports.' }, async () => {
  assert.equal(await isPortFree(1), true);
  assert.equal(await nextFreePort('1') === '1', process.getuid() === 0);
});

for (const host of ['127.0.0.1', '0.0.0.0', '::1', '::']) {
  test(`a port held on ${host} is not free`, async (t) => {
    const server = createServer((socket) => socket.destroy());
    const listening = await new Promise((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(0, host, () => resolve(true));
    });
    if (!listening) { t.skip(`This computer has no ${host}.`); return; }
    const { port } = server.address();
    assert.equal(await isPortFree(port), false);
    await new Promise((resolve) => server.close(resolve));
    assert.equal(await isPortFree(port), true);
  });
}
