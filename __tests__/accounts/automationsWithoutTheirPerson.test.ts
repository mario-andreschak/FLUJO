/**
 * @jest-environment node
 *
 * Automations whose person may not run things here any more wait. "Needs you" says so, together for all of that person,
 * and somebody else can let them go on.
 */
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { followMatters, listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import { answerMatter } from '@/backend/services/pendingInputs/openMatters';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { AccountsFile, AccountUser } from '@/shared/types/accounts';
import { matterOfMissing } from '@/shared/types/chatPage';
import { passwordHash } from './fixtures';
import { useTemporaryDataDir } from './helpers';
import { waitUntil } from '../helpers/waitFor';

const viewer = { personas: true, machines: false };
const [anna, ben] = ['u_anna000000000000000', 'u_ben0000000000000000'];
const person = (id: string, displayName: string, role: AccountUser['role'] = 'member'): AccountUser => ({
  id, name: displayName.toLowerCase(), displayName, passwordHash: passwordHash(), role, hostAccess: false, disabled: false,
  generation: 1, createdAt: 1,
});
const team = (member: 'member' | 'viewer'): AccountsFile => ({
  schemaVersion: 1, enabled: true, revision: 0, apiTokens: [], users: [person(anna, 'Anna'), person(ben, 'Ben', 'admin')],
  teams: [{ id: 't_sales0000000000000', name: 'Sales', generation: 1, createdAt: 1, members: [
    { userId: ben, role: 'owner', state: 'member' }, { userId: anna, role: member, state: 'member' },
  ] }],
  workspaces: { 'default-workspace': { ownerType: 'team', ownerId: 't_sales0000000000000', assignedAt: 1 } },
});
const as = <T>(userId: string, work: () => Promise<T>) =>
  runWithAccountPrincipal({ kind: 'session', userId, sessionId: `s_${userId}`, generation: 1 }, work);
const automation = async (name: string, enabled = true) => (await getSchedulerService()
  .create({ name, enabled, flowId: 'flow-1', prompt: 'Go', trigger: { type: 'webhook', token: `token-of-${name}` } })).execution!.id;
const people = async () => (await listOpenMatters(viewer)).matters
  .filter(({ options }) => ['starter', 'owner'].includes((options as { kind?: string } | undefined)?.kind ?? ''));

let restore: () => Promise<void>;
beforeEach(async () => {
  ({ restore } = await useTemporaryDataDir());
  globalThis.__flujoMatterNews?.clear();
});
afterEach(() => restore());

it('are told as soon as that person may only look, and go on with the rights of somebody else', async () => {
  await mutateAccounts(() => team('member'));
  const ids = await as(anna, () => Promise.all([automation('Morning'), automation('Noon')]));
  await as(anna, () => automation('Off', false));
  const ofBen = await as(ben, () => automation('Evening'));
  expect(await people()).toEqual([]);

  const matterId = matterOfMissing({ kind: 'starter', id: anna });
  const view = await followMatters(viewer);
  const words: string[] = [];
  const stop = view.watch(({ opened, closed }) => { words.push(...opened.map(({ id }) => `+${id}`), ...closed.map((id) => `-${id}`)); });
  await mutateAccounts((current) => ({ ...team('viewer'), revision: current!.revision }));
  await waitUntil(() => words.includes(`+${matterId}`));
  const [matter, ...others] = await people();
  expect(others).toEqual([]);
  expect(matter).toMatchObject({ id: matterId, title: 'Anna', actions: ['take-over', 'let-rest'], options: { agents: [], others: [] } });
  expect((matter.options as { automations: string[] }).automations.toSorted()).toEqual(['Morning', 'Noon']);

  expect(await as(ben, () => answerMatter(matterId, { action: 'take-over' }, false))).toMatchObject({ input: { outcome: 'answered' } });
  for (const id of [...ids, ofBen]) expect(await getSchedulerService().get(id)).toMatchObject({ startedBy: ben, enabled: true });
  expect(await people()).toEqual([]);
  stop();
});

it('are told no more when that person may run things again', async () => {
  await mutateAccounts(() => team('viewer'));
  await as(anna, () => automation('Morning'));
  expect(await people()).toMatchObject([{ title: 'Anna' }]);
  await mutateAccounts((current) => ({ ...team('member'), revision: current!.revision }));
  expect(await people()).toEqual([]);
});

it('wait for an administrator when the owner of the workspace is switched off', async () => {
  const ofAnna = (disabled: boolean): AccountsFile => ({
    ...team('member'), teams: [], users: [{ ...person(anna, 'Anna'), disabled }, person(ben, 'Ben', 'admin')],
    workspaces: { 'default-workspace': { ownerType: 'user', ownerId: anna, assignedAt: 1 } },
  });
  await mutateAccounts(() => ofAnna(false));
  await as(anna, () => automation('Morning'));
  await mutateAccounts((current) => ({ ...ofAnna(true), revision: current!.revision }));
  const [matter] = await people();
  expect(matter).toMatchObject({ title: 'Anna', actions: ['let-rest'], options: { kind: 'owner', automations: ['Morning'] } });
  expect(await as(ben, () => answerMatter(matter.id, { action: 'take-over' }, false))).toBeUndefined();
  expect(await answerMatter(matter.id, { action: 'let-rest' }, true)).toMatchObject({ input: { outcome: 'answered' } });
  expect(await people()).toEqual([]);
});
