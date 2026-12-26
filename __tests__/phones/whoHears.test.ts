/** With several people each phone hears only of what its person may see at that moment (#2170). */
import fs from 'node:fs/promises';
import path from 'node:path';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { loadConversationMarks, noteOwnChat } from '@/backend/execution/flow/conversationMarks';
import type { SharedState } from '@/backend/execution/flow/types';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { hashPassword } from '@/backend/services/accounts/passwords';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses } from '@/backend/services/flow/flowDeletion';
import { PersonNews } from '@/backend/services/phones/personNews';
import { hearingOf, isSessionOf, personOf, phoneOwnerOf, type PhoneOwner } from '@/backend/services/phones/whoHears';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { AccountsFile, AccountUser } from '@/shared/types/accounts';
import type { Flow } from '@/shared/types/flow';
import type { TriggerConfig } from '@/shared/types/plannedExecution';
import type { StorageKey } from '@/shared/types/storage';
import { runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';
import { TEST_LOG_N, useTemporaryDataDir } from '../accounts/helpers';

const sees = { personas: true, machines: true };
const ids = { boss: 'u_boss000000000000000', anna: 'u_anna000000000000000', ben: 'u_ben0000000000000000', cleo: 'u_cleo000000000000000' };
const TEAM = 't_team000000000000000';
const user = (name: keyof typeof ids, hash: string, role: 'admin' | 'member' = 'member'): AccountUser => ({
  id: ids[name], name, displayName: name, passwordHash: hash, role, hostAccess: false, disabled: false, generation: 1, createdAt: 1,
});

let restore: () => Promise<void>;
let users: Record<'boss' | 'anna' | 'ben' | 'cleo', AccountUser>;
const owners = {} as Record<keyof typeof users, PhoneOwner>;
const news = new Map<string, PersonNews>();

const edit = (to: (file: AccountsFile) => Partial<AccountsFile>) => mutateAccounts((file) => ({ ...file!, ...to(file!) }));
const change = (name: keyof typeof ids, to: Partial<AccountUser>) => edit((file) =>
  ({ users: file.users.map((one) => one.id === ids[name] ? { ...one, ...to } : one) }));

async function asks(workspace: string, id: string, by: PhoneOwner): Promise<void> {
  await runWithWorkspace(workspace, async () => {
    await runWithAccountPrincipal(by.account!, () => noteOwnChat(id));
    await persistConversationState(`conversations/${id}` as StorageKey, {
      conversationId: id, flowId: 'flow', title: id, messages: [], status: 'awaiting_tool_approval', updatedAt: Date.now(), source: 'chat',
      trackingInfo: { executionId: 'x', startTime: 0, nodeExecutionTracker: [] },
      pendingInputs: [{ askedBy: { kind: 'model' }, id: `q-${id}`, kind: 'question', toolCallId: 'c', askedAt: Date.now(), text: '?', questions: [] }],
    } as unknown as SharedState);
  });
  for (const one of news.values()) one.noteChanged(workspace, id);
}

async function hears(owner: PhoneOwner): Promise<string[] | undefined> {
  const hearing = await hearingOf(owner);
  if (!hearing) return undefined;
  const person = personOf(owner);
  if (!news.has(person)) news.set(person, new PersonNews());
  return (await news.get(person)!.look(hearing)).news.map(({ workspace, chat }) => `${workspace}/${chat}`).sort();
}

beforeEach(async () => {
  let dir: string;
  ({ dir, restore } = await useTemporaryDataDir());
  Object.assign(globalThis, { __flujoFleetStore: undefined, __flujo_workspace_names: undefined });
  for (const name of ['default-workspace', 'team-ws', 'cleo-ws', 'nobodys-ws']) await fs.mkdir(path.join(dir, 'workspaces', name, 'db'), { recursive: true });
  const hash = await hashPassword('a long enough test passphrase', TEST_LOG_N);
  users = { boss: user('boss', hash, 'admin'), anna: user('anna', hash), ben: user('ben', hash), cleo: user('cleo', hash) };
  await mutateAccounts(() => ({
    schemaVersion: 1, enabled: true, revision: 0, users: Object.values(users), apiTokens: [],
    teams: [{ id: TEAM, name: 'Team', generation: 1, createdAt: 1, members: [
      { userId: ids.anna, role: 'owner', state: 'member' }, { userId: ids.ben, role: 'member', state: 'member' },
    ] }],
    workspaces: {
      'default-workspace': { ownerType: 'user', ownerId: ids.boss, assignedAt: 1 },
      'team-ws': { ownerType: 'team', ownerId: TEAM, assignedAt: 1 },
      'cleo-ws': { ownerType: 'user', ownerId: ids.cleo, assignedAt: 1 },
    },
  }));
  news.clear();
  for (const name of Object.keys(users) as (keyof typeof users)[]) {
    const { token, session } = await createAccountSession(users[name]);
    owners[name] = {
      account: { kind: 'session', userId: ids[name], sessionId: session.id, generation: 1 }, session: token, sees,
    };
  }
  for (const [name, owner] of Object.entries(owners)) {
    await runWithAccountPrincipal(owner.account!, () => Promise.all(['default-workspace', 'team-ws', 'cleo-ws', 'nobodys-ws'].map((workspace) => runWithWorkspace(workspace, () => loadConversationMarks()))));
    expect([name, await hears(owner)]).toEqual([name, []]);
  }
});
afterEach(() => restore());

it('tells each person only of their own chats, and the one who runs FLUJO nothing of the others', async () => {
  await asks('default-workspace', 'boss-chat', owners.boss);
  await asks('team-ws', 'anna-chat', owners.anna);
  await asks('team-ws', 'ben-chat', owners.ben);
  await asks('cleo-ws', 'cleo-chat', owners.cleo);
  expect(await hears(owners.boss)).toEqual(['default-workspace/boss-chat']);
  expect(await hears(owners.anna)).toEqual(['team-ws/anna-chat']);
  expect(await hears(owners.ben)).toEqual(['team-ws/ben-chat']);
  expect(await hears(owners.cleo)).toEqual(['cleo-ws/cleo-chat']);
});

it('tells everybody of a workspace about something deleted there that an automation needs, and nobody else', async () => {
  await runWithWorkspace('team-ws', () => runWithAccountPrincipal(owners.anna.account!, async () => {
    await flowService.saveFlow({ id: 'report', name: 'Report writer', nodes: [], edges: [] } as unknown as Flow);
    await getSchedulerService().create({ name: 'Morning', prompt: 'Go', enabled: true, trigger: { type: 'webhook' } as TriggerConfig, flowId: 'report' });
    expect(await hears(owners.ben)).toEqual([]);
    await deleteFlowAndMoveUses('report', null, null);
  }));
  const isThere = ['team-ws/missing~agent:report'];
  await waitUntil(async () => (await hears(owners.ben))?.length === 1, { waitingFor: 'the news of the deleted agent' });
  expect(await hears(owners.anna)).toEqual(isThere);
  expect(await hears(owners.ben)).toEqual(isThere);
  expect(await hears(owners.boss)).toEqual([]);
  expect(await hears(owners.cleo)).toEqual([]);
});

it('ends at once for somebody who left the team, was shut out or whose rights changed', async () => {
  await asks('team-ws', 'ben-chat', owners.ben);
  await edit((file) => ({ teams: file.teams.map((team) => ({ ...team, members: team.members.filter(({ userId }) => userId !== ids.ben) })) }));
  expect(await hears(owners.ben)).toEqual([]);
  await change('cleo', { disabled: true });
  expect(await hears(owners.cleo)).toBeUndefined();
  await change('anna', { generation: 2 });
  expect(await hears(owners.anna)).toBeUndefined();
  await edit(() => ({ enabled: false }));
  expect(await hears(owners.boss)).toBeUndefined();
});

it('counts the linked machines only for the one who runs FLUJO', async () => {
  expect((await hearingOf(owners.boss))?.machines).toBe(true);
  expect((await hearingOf(owners.anna))?.machines).toBe(false);
  await change('anna', { role: 'admin' });
  await change('boss', { role: 'member' });
  expect((await hearingOf(owners.boss))?.machines).toBe(false);
});

it('takes a phone only from a browser that signed in, and knows it again when it signs out', async () => {
  const { token } = await createAccountSession(users.anna);
  const request = (cookie: string) => new Request('http://localhost:4200/api/phones', { headers: { cookie } });
  const owner = await runWithAccountPrincipal(owners.anna.account!, () => phoneOwnerOf(request(`flujo-session=${token}`), sees));
  expect(owner?.account?.userId).toBe(ids.anna);
  expect(isSessionOf(request(`flujo-session=${token}`))(owner!)).toBe(true);
  expect(isSessionOf(request('flujo-session=another'))(owner!)).toBe(false);
  expect(JSON.stringify(owner)).not.toContain(token);
  expect(await runWithAccountPrincipal({ kind: 'api-token', userId: ids.anna } as never, () => phoneOwnerOf(request(''), sees))).toBeUndefined();
});
