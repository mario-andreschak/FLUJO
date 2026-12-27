/**
 * A tool that needs one more right, or a sign-in the provider took back, says that a person has to
 * sign in, and the page Apps offers it. Both read as a broken line whose outcome nobody knows.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({
  info: jest.fn(), debug: jest.fn(), verbose: jest.fn(), warn: jest.fn(), error: jest.fn(),
}) }));

import { mcpService } from '@/backend/services/mcp';
import { signIn, storeConfig, streamableServer } from '../utils/mcpOAuthHarness';
import { waitUntil } from '../helpers/waitFor';

const root = path.resolve(__dirname, '..', '..');
const WANTS_SIGN_IN = { success: false, requiresAuthentication: true, error: expect.stringContaining('wants a person to sign in') };
let provider: ChildProcessWithoutNullStreams;
let addresses: { resource: string; control: string };
let profile: Awaited<ReturnType<typeof installPrivateProfileFixture>>;

beforeAll(async () => {
  profile = await installPrivateProfileFixture();
  global.__mcp_starting_up = false;
  provider = spawn(process.execPath, [path.join(root, 'scripts', 'mcp-oauth-reference-server.mjs')], { cwd: root, windowsHide: true });
  addresses = JSON.parse(await new Promise<string>((resolve, reject) => {
    provider.stdout.once('data', chunk => resolve(String(chunk)));
    provider.once('exit', code => reject(new Error(`The provider ended with ${code}`)));
  }));
});
afterAll(async () => {
  await mcpService.disconnectServer('notes');
  const ended = new Promise(resolve => { provider.once('exit', resolve); });
  provider.stdin.end();
  await ended;
  await profile.restore();
});

const call = (tool: string) => mcpService.callTool('notes', tool, {});
const status = () => mcpService.getServerStatus('notes');
const signInAndRestart = async () => {
  expect((await signIn('notes', 'http://localhost:4200')).landing?.searchParams.get('oauth_success')).toBe('notes');
  await mcpService.disconnectServer('notes');
  expect(await mcpService.connectServer('notes')).toMatchObject({ success: true });
};

it('asks for the sign-in a tool needs and goes on with the others', async () => {
  await storeConfig(streamableServer('notes', addresses.resource));
  expect(await mcpService.connectServer('notes')).toMatchObject({ success: false, requiresAuthentication: true });
  await signInAndRestart();

  expect(await call('write_note')).toMatchObject(WANTS_SIGN_IN);
  expect(await call('read_note')).toMatchObject({ success: true });
  expect(await status()).toMatchObject({ status: 'connected', asksForMoreRights: true });

  await signInAndRestart();
  expect(await call('write_note')).toMatchObject({ success: true });
  expect(await status()).not.toHaveProperty('asksForMoreRights');
}, 60_000);

it('asks to sign in again when the provider took the sign-in back', async () => {
  await fetch(`${addresses.control}/revoke-grants`, { method: 'POST' });
  await fetch(`${addresses.control}/expire-access-tokens`, { method: 'POST' });
  expect(await call('read_note')).toMatchObject(WANTS_SIGN_IN);
  await waitUntil(async () => (await status()).status === 'requires_authentication');
  await signInAndRestart();
  expect(await call('read_note')).toMatchObject({ success: true });
}, 60_000);
