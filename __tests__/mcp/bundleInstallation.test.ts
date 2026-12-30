/** A bundle file comes in parts, and installing it is work of the server: a real file, a real folder and a real running app. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { POST as BUNDLES } from '@/app/api/mcp/bundles/route';
import { DELETE as END, POST as START } from '@/app/api/mcp/servers/[name]/installation/route';
import { GET as STATUS } from '@/app/api/mcp/status/route';
import { PUT as UPLOAD } from '@/app/api/uploads/[uploadId]/route';
import { mcpService } from '@/backend/services/mcp';
import { pauseInstallations, resumeInterruptedInstallations } from '@/backend/services/mcp/appInstallations';
import { mcpbInstallDir, mcpbRoot } from '@/backend/services/mcp/mcpb/files';
import { ordinaryBackupData } from '@/backend/services/workspace/backupExport';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { isInstalling } from '@/shared/types/mcp/appInstallation';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import type { McpbReview } from '@/shared/types/mcp/mcpb';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { waitUntil } from '../helpers/waitFor';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

/** Called before a file of a bundle is unpacked. */
let mockBeforeFile: (name: string) => Promise<void> = async () => {};
jest.mock('@/backend/utils/zip/zipReader', () => {
  const real = jest.requireActual('@/backend/utils/zip/zipReader');
  return {
    ...real,
    async *zipMemberChunks(input: unknown, member: { name: string }) {
      if (member.name !== 'manifest.json') await mockBeforeFile(member.name);
      yield* real.zipMemberChunks(input, member);
    },
  };
});

/** Whether the file of a bundle was there each time a new installation was written down. */
const mockFileWasThere: boolean[] = [];
jest.mock('@/backend/services/workspace/backupRestoreFs', () => {
  const real = jest.requireActual('@/backend/services/workspace/backupRestoreFs');
  const { existsSync } = jest.requireActual('node:fs');
  return {
    ...real,
    async atomicWriteWithoutLinks(root: string, file: string, bytes: Buffer) {
      if (file.endsWith('job.json') && !existsSync(file)) mockFileWasThere.push(existsSync(file.replace(/job\.json$/, 'bundle.mcpb')));
      return real.atomicWriteWithoutLinks(root, file, bytes);
    },
  };
});

const HELLO = path.join(__dirname, 'fixtures', 'mcpb-hello');
let fixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;

async function bundle(version = '1.0.0', extra: Record<string, string | Buffer> = {}): Promise<Buffer> {
  const zip = new JSZip();
  const manifest = JSON.parse(await fs.readFile(path.join(HELLO, 'manifest.json'), 'utf8'));
  zip.file('manifest.json', JSON.stringify({ ...manifest, version }));
  zip.file('server/index.js', await fs.readFile(path.join(HELLO, 'server', 'index.js')));
  for (const [name, content] of Object.entries({ [`server/${version}.txt`]: version, ...extra })) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const send = (route: string, method: string, body: BodyInit) => new NextRequest(`http://localhost:4200${route}`, {
  method, headers: { host: 'localhost:4200' }, body,
});
async function sendPart(id: string, bytes: Buffer, from: number, to = bytes.length) {
  const answer = await UPLOAD(send(`/api/uploads/${id}?offset=${from}&size=${bytes.length}`, 'PUT', new Uint8Array(bytes.subarray(from, to))), { params: Promise.resolve({ uploadId: id }) });
  return (await answer.json()) as { received: number };
}
async function ask(body: Record<string, unknown>) {
  const answer = await BUNDLES(send('/api/mcp/bundles', 'POST', JSON.stringify(body)));
  return { status: answer.status, body: await answer.json() };
}
async function look(bytes: Buffer) {
  const uploadId = randomUUID();
  await sendPart(uploadId, bytes, 0);
  return { uploadId, review: (await ask({ action: 'review', uploadId })).body as McpbReview };
}
async function add(bytes: Buffer, userConfig: Record<string, unknown> = { token: 'secret-token' }) {
  const { uploadId, review } = await look(bytes);
  return ask({ action: 'install', uploadId, reviewedDigest: review.digest, serverName: review.suggestedServerName, userConfig });
}

const named = { params: Promise.resolve({ name: 'hello-bundle' }) };
const status = async () => ((await (await STATUS()).json()) as Record<string, AppStatus>)['hello-bundle'];
const installation = async () => (await status())?.installation;
const ended = () => waitUntil(async () => { const now = await installation(); return !now || !isInstalling(now); });
const config = async () => {
  const all = await mcpService.loadServerConfigs();
  return Array.isArray(all) ? all.find(({ name }) => name === 'hello-bundle') as MCPStdioConfig | undefined : undefined;
};
const greet = async () => (await mcpService.callTool('hello-bundle', 'hello', { name: 'Ada' })).data;
const folders = async () => (await fs.readdir(mcpbRoot()).catch(() => [])).sort();

/** Holds the unpacking at one file until the returned function is called. */
function holdAt(name: string) {
  let goOn = () => {};
  let isThere = false;
  const over = new Promise<void>(resolve => { goOn = resolve; });
  mockBeforeFile = async file => { if (file === name) { isThere = true; await over; } };
  return { goOn, reached: () => waitUntil(() => isThere) };
}

beforeEach(async () => { fixture = await installPrivateProfileFixture(); });
afterEach(async () => {
  mockBeforeFile = async () => {};
  jest.restoreAllMocks();
  await pauseInstallations();
  await mcpService.disconnectAll('test');
  await fixture.restore();
});

it('takes a bundle larger than one request in parts, goes on after a reload, and installs it on after a restart', async () => {
  const big = randomBytes(40 * 1024 ** 2);
  const bytes = await bundle('1.0.0', { 'big.bin': big });
  const id = randomUUID();
  const part = 16 * 1024 ** 2;
  expect(await sendPart(id, bytes, 0, part)).toEqual({ received: part });
  expect(await sendPart(id, bytes, part, 2 * part)).toEqual({ received: 2 * part });
  // The page was loaded again and begins as if nothing was sent.
  expect(await sendPart(id, bytes, 0, part)).toEqual({ received: 2 * part });
  expect(await sendPart(id, bytes, 2 * part)).toEqual({ received: bytes.length });

  const review = (await ask({ action: 'review', uploadId: id })).body as McpbReview;
  expect(review).toMatchObject({ digest: createHash('sha256').update(bytes).digest('hex'), suggestedServerName: 'hello-bundle', files: { packedBytes: bytes.length } });
  expect(await folders()).toEqual([]);

  const hold = holdAt('big.bin');
  const answer = await ask({ action: 'install', uploadId: id, reviewedDigest: review.digest, serverName: 'hello-bundle', userConfig: { greeting: 'Hi', token: 'secret-token' } });
  expect(answer).toEqual({ status: 202, body: { serverName: 'hello-bundle' } });
  await hold.reached();
  expect(await installation()).toMatchObject({ kind: 'install', isNew: true, state: 'running', step: 'install' });
  const paused = pauseInstallations();
  hold.goOn();
  await paused;
  expect(await installation()).toMatchObject({ state: 'running' });
  expect(JSON.stringify(await fs.readdir(fixture.root, { recursive: true }))).toContain('bundle.mcpb');

  await resumeInterruptedInstallations();
  await ended();
  expect(await installation()).toBeUndefined();
  expect((await fs.readFile(path.join(mcpbInstallDir('hello-bundle'), 'big.bin'))).equals(big)).toBe(true);
  expect(await greet()).toMatchObject({ content: [{ type: 'text', text: 'Hi, Ada!' }] });
  expect(await config()).toMatchObject({
    command: 'node', args: [`${mcpbInstallDir('hello-bundle')}/server/index.js`], rootPath: mcpbInstallDir('hello-bundle'),
    source: { type: 'mcpb', bundleName: 'hello-bundle', version: '1.0.0', secretEnv: { token: 'HELLO_TOKEN' } },
  });
  expect(JSON.stringify(await fs.readdir(fixture.root, { recursive: true }))).not.toContain('bundle.mcpb');
}, 120_000);

it('never writes a secret as it was typed, also not while the installation waits', async () => {
  const hold = holdAt('server/index.js');
  await add(await bundle(), { token: 'a-very-secret-token' });
  await hold.reached();
  for (const entry of await fs.readdir(fixture.root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) expect(await fs.readFile(path.join(entry.parentPath, entry.name), 'utf8')).not.toContain('a-very-secret-token');
  }
  hold.goOn();
  await ended();
  expect((await config())?.env.HELLO_TOKEN).toMatchObject({ value: expect.stringMatching(/^encrypted:/), metadata: { isSecret: true } });
}, 90_000);

it('brings an app to a new version while the old one works, and keeps its key and that it is off', async () => {
  await add(await bundle(), { greeting: 'Hi', token: 'secret-token' });
  await ended();
  const token = (await config())?.env.HELLO_TOKEN;
  const hold = holdAt('server/2.0.0.txt');
  expect(await add(await bundle('2.0.0'), { greeting: 'Hi', token: '' })).toMatchObject({ status: 202 });
  await hold.reached();
  expect(await installation()).toMatchObject({ kind: 'update', step: 'install' });
  expect(await greet()).toMatchObject({ content: [{ type: 'text', text: 'Hi, Ada!' }] });
  hold.goOn();
  await ended();
  expect(await config()).toMatchObject({ env: { HELLO_TOKEN: token }, source: { version: '2.0.0' }, rootPath: mcpbInstallDir('hello-bundle-2') });
  await waitUntil(async () => (await folders()).join() === 'hello-bundle-2');
  expect(await greet()).toMatchObject({ content: [{ type: 'text', text: 'Hi, Ada!' }] });

  await mcpService.updateServerConfig('hello-bundle', { disabled: true });
  await add(await bundle('3.0.0'), { token: '' });
  await ended();
  expect(await config()).toMatchObject({ disabled: true, source: { version: '3.0.0' } });
}, 120_000);

it('asks for the file of an app that came back from a backup, and installs it in its place', async () => {
  await add(await bundle(), { greeting: 'Hi', token: 'secret-token' });
  await ended();
  await mcpService.disconnectServer('hello-bundle');
  expect((await look(await bundle())).review.existing).toMatchObject({ serverName: 'hello-bundle', hasFiles: true });
  await saveItem(StorageKey.MCP_SERVERS, ordinaryBackupData('mcpServers', await loadItem(StorageKey.MCP_SERVERS, {})));
  await fs.rm(mcpbRoot(), { recursive: true, maxRetries: 10, retryDelay: 100 });
  expect(await installation()).toMatchObject({ kind: 'install', needsInstall: true, needsFile: true });
  expect((await look(await bundle())).review.existing).toMatchObject({ serverName: 'hello-bundle', hasFiles: false });

  const hold = holdAt('server/index.js');
  expect(await add(await bundle(), { greeting: 'Hi', token: 'secret-token' })).toMatchObject({ status: 202, body: { serverName: 'hello-bundle' } });
  await hold.reached();
  expect(await installation()).toMatchObject({ kind: 'install', step: 'install' });
  hold.goOn();
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await greet()).toMatchObject({ content: [{ type: 'text', text: 'Hi, Ada!' }] });
  expect(Object.keys(await (await STATUS()).json()).filter(name => name.startsWith('hello'))).toEqual(['hello-bundle']);
}, 90_000);

it('stops an update and leaves the version before as it was', async () => {
  await add(await bundle());
  await ended();
  const before = await config();
  const hold = holdAt('server/2.0.0.txt');
  await add(await bundle('2.0.0'));
  await hold.reached();
  await END(send('/', 'DELETE', '{}'), named);
  hold.goOn();
  await waitUntil(async () => !await installation());
  expect(await config()).toEqual(before);
  expect(await folders()).toEqual(['hello-bundle']);
  expect(await greet()).toMatchObject({ content: [{ type: 'text', text: 'Hello, Ada!' }] });
}, 90_000);

it('writes an installation down only once its file is there, also when it is tried again', async () => {
  mockFileWasThere.length = 0;
  mockBeforeFile = async () => { throw new Error('Cannot be unpacked'); };
  await add(await bundle());
  await ended();
  mockBeforeFile = async () => {};
  await START(send('/api/mcp/servers/hello-bundle/installation', 'POST', JSON.stringify({ kind: 'install' })), named);
  await ended();
  expect(mockFileWasThere).toEqual([true, true]);
  expect(await greet()).toMatchObject({ content: [{ type: 'text', text: 'Hello, Ada!' }] });
}, 90_000);

it('puts another version on top of one that is still on its way', async () => {
  const hold = holdAt('server/1.0.0.txt');
  await add(await bundle());
  await hold.reached();
  const second = add(await bundle('2.0.0'), { token: '' });
  hold.goOn();
  expect(await second).toMatchObject({ status: 202, body: { serverName: 'hello-bundle' } });
  await ended();
  expect((await config())?.source).toMatchObject({ version: '2.0.0' });
  expect(await greet()).toMatchObject({ content: [{ type: 'text', text: 'Hello, Ada!' }] });
}, 90_000);

it('says that the disk is full, leaves nothing of it there, and installs the same file later', async () => {
  mockBeforeFile = async () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); };
  await add(await bundle());
  await ended();
  expect(await installation()).toMatchObject({ state: 'failed', needsInstall: true, error: 'The disk ran out of space while unpacking the bundle.' });
  expect(await folders()).toEqual([]);
  mockBeforeFile = async () => {};
  expect((await START(send('/', 'POST', JSON.stringify({ kind: 'install' })), named)).status).toBe(202);
  await ended();
  expect(await installation()).toBeUndefined();
  expect(await greet()).toMatchObject({ content: [{ type: 'text', text: 'Hello, Ada!' }] });
}, 90_000);

it('says before it begins that a bundle does not fit on the disk', async () => {
  const { statfs } = fs;
  jest.spyOn(fs, 'statfs').mockImplementation(async (...args: Parameters<typeof statfs>) => Object.assign(await statfs(...args), { bavail: 20_000, bsize: 4096 }));
  expect(await add(await bundle('1.0.0', { 'large.txt': 'x'.repeat(40 * 1024 ** 2) }))).toMatchObject({ status: 507, body: { code: 'disk-full' } });
  expect(await config()).toBeUndefined();
}, 90_000);

it('ends an archive that blows up at the first byte more than it promised', async () => {
  const size = 200 * 1024 ** 2;
  const bytes = await bundle('1.0.0', { 'bomb.bin': Buffer.alloc(size) });
  const claimed = Buffer.alloc(4);
  claimed.writeUInt32LE(size);
  const small = Buffer.alloc(4);
  small.writeUInt32LE(10);
  let found = 0;
  for (let at = bytes.indexOf(claimed); at >= 0; at = bytes.indexOf(claimed, at + 4)) { small.copy(bytes, at); found += 1; }
  expect(found).toBe(2);
  await add(bytes);
  await ended();
  expect(await installation()).toMatchObject({ state: 'failed', error: expect.stringContaining('"bomb.bin" in this bundle is not what the bundle says.') });
  const left = await fs.readdir(fixture.root, { recursive: true, withFileTypes: true });
  expect(left.filter(({ name }) => name === 'bomb.bin')).toEqual([]);
}, 90_000);

it('asks for the file again when it is not there any more', async () => {
  expect(await ask({ action: 'review', uploadId: randomUUID() })).toMatchObject({ status: 404, body: { code: 'not-a-bundle' } });
  expect(await ask({ action: 'review', uploadId: '../db/keys' })).toMatchObject({ status: 404 });
});
