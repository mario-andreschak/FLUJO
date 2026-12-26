import { runForAutomationStarter, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { appUnavailable } from '@/backend/execution/flow/appUnavailable';
import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { normalizeChatError } from '@/backend/execution/flow/normalizeError';
import { mcpService } from '@/backend/services/mcp';
import type { MCPNodeReference } from '@/backend/execution/flow/types';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { accountsFixture, ids } from './fixtures';
import { useTemporaryDataDir } from './helpers';

const NAME = 'notes';
const REFUSED = { success: false, statusCode: 403, errorCode: 'HOST_ACCESS_REQUIRED' };
const as = <T>(userId: string, work: () => Promise<T>) => runWithWorkspace('sales-ws', () => (
  runWithAccountPrincipal({ kind: 'session', userId, sessionId: `s_${userId}`, generation: 1 }, work)));
const stateFor = (userId: string) => as(userId, () => mcpService.getServerStatus(NAME));

let restore: () => Promise<void>;
beforeEach(async () => {
  ({ restore } = await useTemporaryDataDir());
  await runWithWorkspace('sales-ws', () => saveItem(StorageKey.MCP_SERVERS, { [NAME]: { transport: 'stdio', command: 'node', args: ['notes.js'] } }));
  const accounts = accountsFixture();
  await mutateAccounts(() => ({ ...accounts, users: accounts.users.map(user => ({ ...user, hostAccess: false })) }));
});
afterEach(async () => { await restore(); });

it('an app a member may not start is not broken: the member reads who can, and an admin finds it asleep', async () => {
  await expect(as(ids.ben, () => mcpService.connectServer(NAME))).resolves.toMatchObject(REFUSED);
  expect(await stateFor(ids.ben)).toMatchObject({ status: 'error', errorCode: 'HOST_ACCESS_REQUIRED' });
  expect(await stateFor(ids.admin)).toMatchObject({ status: 'disconnected' });
});

it('the apps of a workspace a member opened first do not stay on "Starting"', async () => {
  await as(ids.ben, () => mcpService.startEnabledServers());
  expect(await stateFor(ids.ben)).toMatchObject({ status: 'error', errorCode: 'HOST_ACCESS_REQUIRED' });
  expect(await stateFor(ids.admin)).toMatchObject({ status: 'disconnected' });
});

it('an app that runs works for everybody, and a member cannot stop it by starting it again', async () => {
  const running = { transport: { close: jest.fn() }, close: jest.fn() };
  await runWithWorkspace('sales-ws', async () => {
    (mcpService as unknown as { clients: Map<string, unknown> }).clients.set(NAME, running);
  });
  await expect(as(ids.ben, () => mcpService.forceReconnect(NAME))).resolves.toMatchObject(REFUSED);
  expect(running.close).not.toHaveBeenCalled();
  expect(await stateFor(ids.ben)).toMatchObject({ status: 'connected' });
  await runWithWorkspace('sales-ws', async () => {
    (mcpService as unknown as { clients: Map<string, unknown> }).clients.delete(NAME);
  });
});

it.each([
  ['the chat of a member', (work: () => Promise<unknown>) => as(ids.ben, work)],
  ['an automation of a member', (work: () => Promise<unknown>) => runWithWorkspace('sales-ws', () => runForAutomationStarter(ids.ben, work))],
])('%s keeps the reason with its code', async (_who, inTheNameOf) => {
  const mcpNodes = [{ id: 'app', properties: { boundServer: NAME } }] satisfies MCPNodeReference[];
  const result = await inTheNameOf(() => ToolHandler.processMCPNodes({ mcpNodes })) as Awaited<ReturnType<typeof ToolHandler.processMCPNodes>>;
  if (result.success) throw new Error('The app started.');
  const reason = normalizeChatError(appUnavailable(result.error, { name: 'Write', agentId: 'a' }));
  expect(reason).toMatchObject({ code: 'HOST_ACCESS_REQUIRED' });
  expect(reason.app).toBeUndefined();
});
