import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';

const before = process.env.FLUJO_EXPOSURE_MODE;
afterEach(() => { if (before === undefined) delete process.env.FLUJO_EXPOSURE_MODE; else process.env.FLUJO_EXPOSURE_MODE = before; });

it.each([
  ['localhost', '192.168.1.20:4200', 'ONLY_ITS_COMPUTER'],
  ['network', 'flujo.example', 'ADDRESS_NOT_OPEN'],
])('says why a FLUJO open for %s does not answer at %s', async (mode, host, code) => {
  process.env.FLUJO_EXPOSURE_MODE = mode;
  const response = await proxy(new NextRequest(`http://${host}/api/workspaces`, { headers: { host } }));
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code });
});
