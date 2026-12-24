/** An install runs in a real process of its own: FLUJO answers other requests meanwhile, and Cancel ends it. */
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { GET as getCwd } from '@/app/api/cwd/route';
import { POST } from '@/app/api/git/route';
import { createNdjsonParser } from '@/shared/utils/ndjson';
import { waitUntil } from '../helpers/waitFor';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

let fixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
let folder: string;
beforeEach(async () => {
  fixture = await installPrivateProfileFixture();
  folder = path.join(fixture.root, 'mcp-servers', 'example');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'install.js'), `
    const fs = require('node:fs');
    fs.writeFileSync('started', '');
    console.log('first line');
    const look = setInterval(() => { if (fs.existsSync('go-on')) { clearInterval(look); console.log('last line'); } else fs.writeFileSync('alive', String(Date.now())); }, 20);
  `);
});
afterEach(async () => { await fixture.restore(); });

const install = (signal?: AbortSignal) => POST(new NextRequest('http://localhost/api/git', {
  method: 'POST',
  headers: { 'content-type': 'application/json', host: 'localhost' },
  body: JSON.stringify({ action: 'install', savePath: folder, installCommand: 'node install.js' }),
  signal,
}));
const started = () => waitUntil(() => existsSync(path.join(folder, 'started')));

it('answers another request while the install is still running', async () => {
  const response = await install();
  const text = response.text();
  await started();
  const other = await getCwd(new NextRequest('http://localhost/api/cwd', { headers: { host: 'localhost' } }));
  expect(other.status).toBe(200);

  await fs.writeFile(path.join(folder, 'go-on'), '');
  const events = createNdjsonParser<{ type: string; success?: boolean; commandOutput?: string }>().push(await text);
  expect(events.at(-1)).toMatchObject({ type: 'result', success: true, commandOutput: expect.stringMatching(/first line\s+last line/) });
});

it('ends the install when the person cancels it', async () => {
  const cancel = new AbortController();
  const response = await install(cancel.signal);
  void response.text().catch(() => undefined);
  await started();
  await waitUntil(() => existsSync(path.join(folder, 'alive')));
  cancel.abort();
  let last = '';
  let same = 0;
  await waitUntil(async () => {
    const now = await fs.readFile(path.join(folder, 'alive'), 'utf8');
    same = now === last ? same + 1 : 0;
    last = now;
    return same > 100;
  });
});
