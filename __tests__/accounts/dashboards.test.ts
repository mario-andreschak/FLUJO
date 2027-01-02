jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));

/** What each person keeps on the dashboard, and what becomes of it when several windows change it. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { GET, PATCH } from '@/app/api/dashboard/route';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { changeDashboard, readDashboard } from '@/backend/services/dashboard';
import type { DashboardChange, DashboardTile } from '@/shared/types/dashboard';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { accountsFixture, people } from './fixtures';
import { useTemporaryDataDir } from './helpers';

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
beforeEach(async () => {
  data = await useTemporaryDataDir();
  await fs.mkdir(getWorkspaceDbDir(), { recursive: true });
});
afterEach(() => data.restore());

const tile = (id: string, more: Partial<DashboardTile> = {}): DashboardTile =>
  ({ id, serverName: 'Boards', uri: 'ui://boards/board', number: 1, width: 2, height: 4, ...more });
const ids = async () => (await readDashboard()).tiles.map(({ id }) => id);
const route = (change: unknown) => PATCH(new NextRequest('http://localhost:4200/api/dashboard', {
  method: 'PATCH', headers: { host: 'localhost:4200', 'content-type': 'application/json' }, body: JSON.stringify(change),
}));

it('keeps what two windows change at the same time', async () => {
  await changeDashboard({ added: [tile('one'), tile('two'), tile('three')] });
  await Promise.all<unknown>([
    changeDashboard({ order: ['three', 'one', 'two'] }),
    changeDashboard({ added: [tile('four')] }),
    changeDashboard({ changed: [tile('two', { width: 4 })] }),
  ]);
  expect(await ids()).toEqual(['three', 'one', 'two', 'four']);
  expect((await readDashboard()).tiles[2]).toMatchObject({ width: 4 });
});

it('does not bring back a tile that another window took away', async () => {
  await changeDashboard({ added: [tile('one'), tile('two')] });
  await changeDashboard({ removed: ['one'] });
  expect(await changeDashboard({ changed: [tile('one', { height: 8 })], order: ['two', 'one'] })).toEqual({ tiles: [tile('two')] });
});

it('is another one for each person, and the first one to sign in keeps what was there before', async () => {
  await changeDashboard({ added: [tile('before')] });
  await mutateAccounts(() => accountsFixture());
  const as = <Result>(person: keyof typeof people, work: () => Promise<Result>) => runWithAccountPrincipal(people[person], work);
  expect(await as('cleo', ids)).toEqual([]);
  await as('cleo', () => changeDashboard({ added: [tile('of cleo')] }));
  expect(await as('admin', ids)).toEqual(['before']);
  await as('admin', () => changeDashboard({ removed: ['before'] }));
  expect(await as('admin', ids)).toEqual([]);
  expect(await as('cleo', ids)).toEqual(['of cleo']);
});

it('begins anew when its file is damaged, and keeps a copy', async () => {
  await changeDashboard({ added: [tile('one')] });
  await fs.writeFile(path.join(getWorkspaceDbDir(), 'dashboards.json'), '{ "workspace-owner": [');
  expect(await ids()).toEqual([]);
  expect(await changeDashboard({ added: [tile('two')] })).toEqual({ tiles: [tile('two')] });
  expect((await fs.readdir(getWorkspaceDbDir())).some(name => /^dashboards\.json\.corrupted\./.test(name))).toBe(true);
});

it('takes only what a dashboard has', async () => {
  const full = tile('one', { name: 'Board', chatId: 'chat', ask: { toolName: 'show', args: { topic: 'milk' } }, result: { chatId: 'chat', messageId: 'message' } });
  const saved = await route({ added: [{ ...full, shown: 'the whole answer' }] });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ tiles: [full] });
  for (const wrong of [{ added: [{ id: 'two' }] }, { added: 'two' }, { removed: [3] }, { changed: [tile('one', { width: 0 })] }]) {
    expect((await route(wrong)).status).toBe(400);
  }
  const answer = await GET(new NextRequest('http://localhost:4200/api/dashboard', { headers: { host: 'localhost:4200' } }));
  expect(await answer.json()).toEqual({ tiles: [full] });
});
