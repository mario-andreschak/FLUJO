import http from 'node:http';
import net from 'node:net';
import { listenOnFreePort } from '@/utils/http/listenOnFreePort';
import { freePort } from '../helpers/freePort';

const open: net.Server[] = [];

/** Another program on this computer, or nothing when the computer has no such address. */
async function anotherProgram(host: string): Promise<number | undefined> {
  const server = net.createServer(socket => socket.destroy());
  const listening = await new Promise<boolean>((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(0, host, () => resolve(true));
  });
  if (!listening) return undefined;
  open.push(server);
  return (server.address() as net.AddressInfo).port;
}

function ours(): http.Server {
  const server = http.createServer((_request, response) => response.end('FLUJO'));
  open.push(server);
  return server;
}

const saysOn = async (port: number) => (await fetch(`http://127.0.0.1:${port}`)).text();

afterEach(async () => {
  await Promise.all(open.splice(0).map(server => new Promise(resolve => { server.close(resolve); })));
});

it('takes the first port when nobody has it', async () => {
  const wanted = await freePort();
  expect(await listenOnFreePort(ours(), '127.0.0.1', [wanted, await freePort()])).toBe(wanted);
  expect(await saysOn(wanted)).toBe('FLUJO');
});

it.each(['127.0.0.1', '::1'])('passes over a port another program answers on %s', async (host) => {
  const taken = await anotherProgram(host);
  if (taken === undefined) return;
  const next = await freePort();
  expect(await listenOnFreePort(ours(), '127.0.0.1', [taken, next])).toBe(next);
  expect(await saysOn(next)).toBe('FLUJO');
});

it('takes any free port when other programs have all of them', async () => {
  const taken = [await anotherProgram('127.0.0.1'), await anotherProgram('127.0.0.1')].map(Number);
  const port = await listenOnFreePort(ours(), '127.0.0.1', taken);
  expect(taken).not.toContain(port);
  expect(await saysOn(port)).toBe('FLUJO');
});

it('does not go on with other ports at an address this computer does not have', async () => {
  await expect(listenOnFreePort(ours(), '203.0.113.7', [await freePort()])).rejects.toThrow('EADDRNOTAVAIL');
});
