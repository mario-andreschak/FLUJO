import { Resolver } from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import { hiddenChatResponse } from '@/app/v1/chat/_hiddenChat';
import { learnWhoCallsTheContainer } from '@/backend/services/security/containerCallers';
import { CALLER_MARK_HEADER, containerCallers, noteContainerCallers } from '@/utils/http/callers';
import { assertLocalRequest } from '@/utils/http/localRequest';

const GATEWAY = '172.18.0.1';
const OTHER_CONTAINER = '172.18.0.3';
const DOCKER_DESKTOP = '192.168.65.1';
const variables = ['PORT', 'FLUJO_CONTAINER', 'FLUJO_PORT_ON_THIS_COMPUTER', 'FLUJO_EXPOSURE_MODE'] as const;
const before = Object.fromEntries(variables.map(name => [name, process.env[name]]));
const { emit } = http.Server.prototype;

let isServed = true;
/** What answers at Docker's end of the network: a port that Docker opened to everybody can be reached there too. */
let openAtGateway = false;
let desktop: string | undefined;

beforeEach(() => {
  openAtGateway = false;
  isServed = true;
  desktop = undefined;
  Object.assign(process.env, { PORT: '4200', FLUJO_CONTAINER: '1', FLUJO_PORT_ON_THIS_COMPUTER: '127.0.0.1:4200', FLUJO_EXPOSURE_MODE: 'localhost' });
  jest.spyOn(os, 'networkInterfaces').mockReturnValue({ eth0: [{ address: '172.18.0.2', netmask: '255.255.0.0', family: 'IPv4', mac: '', internal: false, cidr: '172.18.0.2/16' }] });
  jest.spyOn(fs.promises, 'access').mockRejectedValue(new Error('no device'));
  jest.spyOn(fs.promises, 'readFile').mockImplementation(async file => String(file) === '/proc/net/route'
    ? 'Iface\tDestination\tGateway\tFlags\neth0\t000012AC\t00000000\t0001\neth0\t00000000\t010012AC\t0003\n' : 'INTERFACE=eth0\n');
  jest.spyOn(net, 'connect').mockImplementation(((options: { host: string; port: number }) => {
    const socket = new net.Socket();
    const isOpen = isServed && options.port === 4200 && (options.host === '127.0.0.1' || (openAtGateway && options.host === GATEWAY));
    setImmediate(() => socket.emit(isOpen ? 'connect' : 'error', new Error('refused')));
    return socket;
  }) as typeof net.connect);
  jest.spyOn(Resolver.prototype, 'resolve4').mockImplementation((async () => {
    if (!desktop) throw Object.assign(new Error('unknown'), { code: 'ENOTFOUND' });
    return [desktop];
  }) as unknown as typeof Resolver.prototype.resolve4);
});
afterEach(() => {
  jest.restoreAllMocks();
  http.Server.prototype.emit = emit;
  noteContainerCallers(undefined);
  for (const name of variables) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
});

/** A request as it reaches a route: `caller` is the end of the connection. */
const from = (caller: string, headers: Record<string, string> = {}) => new Request('http://localhost:4200/api/x', { headers: {
  host: 'localhost:4200', 'x-forwarded-host': headers.host ?? 'localhost:4200', 'x-forwarded-proto': 'http', 'x-forwarded-for': caller,
  [CALLER_MARK_HEADER]: containerCallers()!.mark, ...headers,
} });
const isThisComputer = (request: Request) => assertLocalRequest(request, { strictLoopback: true, thisComputerOnly: true }) === null;

describe('with the port passed on at this computer only', () => {
  beforeEach(() => learnWhoCallsTheContainer());

  it('knows the page and the programs of this computer', () => {
    expect(isThisComputer(from(GATEWAY))).toBe(true);
    expect(isThisComputer(from(`::ffff:${GATEWAY}`, { host: '127.0.0.1:4200' }))).toBe(true);
    expect(isThisComputer(from(GATEWAY, { origin: 'http://localhost:4200', 'sec-fetch-site': 'same-origin' }))).toBe(true);
    expect(isThisComputer(from('127.0.0.1'))).toBe(true);
  });

  it.each([
    ['another container of the same network', () => from(OTHER_CONTAINER)],
    ['another container that writes that it is this computer', () => from(`${GATEWAY}, ${OTHER_CONTAINER}`)],
    ['another container that writes that it is FLUJO itself', () => from(`127.0.0.1, ${OTHER_CONTAINER}`)],
    ['a request from before the callers were noted', () => from(GATEWAY, { [CALLER_MARK_HEADER]: '' })],
    ['a page of the internet that asks localhost', () => from(GATEWAY, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })],
    ['a page of the internet that loads a picture from localhost', () => from(GATEWAY, { 'sec-fetch-site': 'cross-site' })],
    ['a page of another program on this computer', () => from(GATEWAY, { origin: 'http://localhost:3000', 'sec-fetch-site': 'same-site' })],
    ['a page whose name was pointed at this computer', () => from(GATEWAY, { host: 'rebound.example:4200', origin: 'http://rebound.example:4200' })],
    ['a caller by the address of the computer in its network', () => from(GATEWAY, { host: '192.168.1.20:4200' })],
    ['a caller through another port', () => from(GATEWAY, { host: 'localhost:8080' })],
    ['a proxy that passes on others', () => from(GATEWAY, { forwarded: 'for=203.0.113.9' })],
    ['a proxy that names itself localhost', () => from(GATEWAY, { 'x-forwarded-host': 'flujo.example' })],
    ['a proxy with encryption', () => from(GATEWAY, { 'x-forwarded-proto': 'https' })],
    ['an address of Docker Desktop where there is none', () => from(DOCKER_DESKTOP)],
  ])('leaves %s outside', (_who, request) => { expect(isThisComputer(request())).toBe(false); });
});

it('knows the calls that Docker Desktop passes on from its own address', async () => {
  desktop = DOCKER_DESKTOP;
  await learnWhoCallsTheContainer();
  expect(isThisComputer(from(DOCKER_DESKTOP))).toBe(true);
  expect(isThisComputer(from(OTHER_CONTAINER))).toBe(false);
});

it('does not take another container for Docker Desktop because it has the same name', async () => {
  desktop = OTHER_CONTAINER;
  await learnWhoCallsTheContainer();
  expect(isThisComputer(from(OTHER_CONTAINER))).toBe(false);
});

it.each([
  ['the setting is missing', () => { delete process.env.FLUJO_PORT_ON_THIS_COMPUTER; }],
  ['the setting names every address', () => { process.env.FLUJO_PORT_ON_THIS_COMPUTER = '0.0.0.0:4200'; }],
  ['the setting names no address', () => { process.env.FLUJO_PORT_ON_THIS_COMPUTER = '4200'; }],
  ['the port was opened to others and the setting forgotten', () => { openAtGateway = true; }],
  ['other computers may open FLUJO', () => { process.env.FLUJO_EXPOSURE_MODE = 'network'; }],
])('takes nobody for this computer when %s', async (_when, set) => {
  set();
  await learnWhoCallsTheContainer();
  expect(isThisComputer(from(GATEWAY))).toBe(false);
});

it('looks for an open port only once FLUJO itself answers, because Docker may lead that look back to it', async () => {
  openAtGateway = true;
  isServed = false;
  setTimeout(() => { isServed = true; }, 250);
  await learnWhoCallsTheContainer();
  expect(isThisComputer(from(GATEWAY))).toBe(false);
});

it('says that Docker hides the person at this computer, and to others only that this is not for them', async () => {
  delete process.env.FLUJO_PORT_ON_THIS_COMPUTER;
  await learnWhoCallsTheContainer();
  const codeFor = async (request: Request) => (await assertLocalRequest(request, { strictLoopback: true })!.json()).code;
  expect(await codeFor(from(GATEWAY))).toBe('COMPUTER_UNKNOWN');
  const hidden = hiddenChatResponse(from(GATEWAY));
  expect([hidden.status, (await hidden.json()).code]).toEqual([403, 'COMPUTER_UNKNOWN']);
  expect(hiddenChatResponse(from(GATEWAY, { host: '192.168.1.20:4200' })).status).toBe(404);
  expect(await codeFor(from(GATEWAY, { origin: 'https://evil.example' }))).toBeUndefined();
  expect(await codeFor(from(GATEWAY, { host: '192.168.1.20:4200' }))).toBeUndefined();
});

it('notes the end of the connection behind whatever the caller wrote', async () => {
  await learnWhoCallsTheContainer();
  await learnWhoCallsTheContainer();
  const server = http.createServer((request, response) => {
    response.end(JSON.stringify([request.headers['x-forwarded-for'], request.headers[CALLER_MARK_HEADER] === containerCallers()!.mark]));
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;
  (net.connect as unknown as jest.SpyInstance).mockRestore();
  const ask = (headers: http.OutgoingHttpHeaders) => new Promise<unknown>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, headers }, async response => { resolve(JSON.parse(String((await response.toArray())[0]))); }).once('error', reject);
  });
  try {
    expect(await ask({})).toEqual(['127.0.0.1', true]);
    expect(await ask({ 'x-forwarded-for': GATEWAY, [CALLER_MARK_HEADER]: 'guessed' })).toEqual([`${GATEWAY}, 127.0.0.1`, true]);
  } finally { await new Promise(resolve => { server.close(resolve); }); }
});

it('changes nothing outside of a container', async () => {
  delete process.env.FLUJO_CONTAINER;
  await learnWhoCallsTheContainer();
  expect(containerCallers()).toBeUndefined();
  expect(http.Server.prototype.emit).toBe(emit);
});
