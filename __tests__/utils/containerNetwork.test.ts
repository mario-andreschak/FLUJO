import fs from 'node:fs';
import os from 'node:os';
import { innerInterfaces } from '@/utils/containerNetwork';

const devices = new Map<string, { card?: boolean; type?: string }>();
const wasContainer = process.env.FLUJO_CONTAINER;

beforeEach(() => {
  devices.clear();
  process.env.FLUJO_CONTAINER = '1';
  jest.spyOn(os, 'networkInterfaces').mockImplementation(() => Object.fromEntries([...devices.keys()].map(name => [name, []])));
  const deviceOf = (file: unknown) => devices.get(String(file).split('/')[4]);
  jest.spyOn(fs.promises, 'access').mockImplementation(async file => { if (!deviceOf(file)?.card) throw Object.assign(new Error('no device'), { code: 'ENOENT' }); });
  jest.spyOn(fs.promises, 'readFile').mockImplementation(async file => `${deviceOf(file)?.type ? `DEVTYPE=${deviceOf(file)?.type}\n` : ''}INTERFACE=x\nIFINDEX=2\n`);
});
afterEach(() => {
  jest.restoreAllMocks();
  if (wasContainer === undefined) delete process.env.FLUJO_CONTAINER; else process.env.FLUJO_CONTAINER = wasContainer;
});

it('knows the network Docker makes for a container from the one around the computer', async () => {
  devices.set('eth0', {});
  expect([...await innerInterfaces()]).toEqual(['eth0']);
});

it('keeps the addresses of a container that shares the network of its computer or has one of its own there', async () => {
  devices.set('enp3s0', { card: true }).set('docker0', { type: 'bridge' }).set('eth1', { type: 'macvlan' }).set('eth2', { type: 'ipvlan' });
  expect([...await innerInterfaces()]).toEqual(['docker0']);
});

it('leaves every address alone outside of a container', async () => {
  delete process.env.FLUJO_CONTAINER;
  devices.set('eth0', {});
  expect((await innerInterfaces()).size).toBe(0);
});
