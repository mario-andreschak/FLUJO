/** Agents with memory save something all the time. Whoever opens FLUJO meanwhile does not wait until they rest. */
import { followMatters, listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import { missingMatters } from '@/backend/services/pendingInputs/missingThings';
import { runWithWorkspace } from '@/utils/workspace';
import { StorageKey } from '@/shared/types/storage';
import { tellStoredChange } from '@/utils/storage/storedChanges';

jest.mock('@/backend/services/pendingInputs/missingThings', () => ({ missingMatters: jest.fn() }));

const viewer = { personas: true, machines: false };

it('opens a chat before it is known what is missing, and tells that when it is known', () => runWithWorkspace(`open-matters-missing-later-${process.pid}`, async () => {
  let find!: () => void;
  const matter = { id: 'missing~agent~writer', chat: 'missing~agent~writer', askedAt: 1 } as never;
  jest.mocked(missingMatters).mockImplementation(() => new Promise((resolve) => { find = () => resolve({ matters: [matter], onlyHere: new Set() }); }));
  const matters = await followMatters(viewer);
  const told = new Promise<unknown>((resolve) => { matters.watch(({ opened }) => resolve(opened)); });
  find();
  expect(await told).toEqual([matter]);
}));

it('answers while agents change without a pause, and looks once more for all changes together', () => runWithWorkspace(`open-matters-while-agents-work-${process.pid}`, async () => {
  let isAtWork = true;
  let looks = 0;
  jest.mocked(missingMatters).mockImplementation(async () => {
    looks += 1;
    if (isAtWork) for (let change = 0; change < 50; change += 1) tellStoredChange('personas', 'jim');
    await new Promise((resolve) => { setImmediate(resolve); });
    return { matters: [], onlyHere: new Set() };
  });
  const look = () => listOpenMatters(viewer);
  await look();
  await Promise.all([look(), look()]);

  isAtWork = false;
  await look();
  const looksBefore = looks;
  for (let change = 0; change < 50; change += 1) tellStoredChange(StorageKey.FLOWS);
  await look();
  expect(looks - looksBefore).toBe(2);
}));

it('does not look for what is missing at each step an agent saves', () => runWithWorkspace(`open-matters-agent-steps-${process.pid}`, async () => {
  const find = jest.mocked(missingMatters).mockReset().mockResolvedValue({ matters: [], onlyHere: new Set() });
  const looksAfter = async (collection: string, saved?: unknown) => {
    find.mockClear();
    tellStoredChange(collection, 'one', saved);
    await listOpenMatters(viewer);
    return find.mock.calls.length;
  };
  await listOpenMatters(viewer);
  expect(await looksAfter('persona-activities')).toBe(1);
  expect(await looksAfter('persona-memories')).toBe(1);
  expect(await looksAfter(StorageKey.PLANNED_EXECUTIONS)).toBe(2);

  const jim = { name: 'Jim', composition: { appRefs: ['mail'] }, lifecycleState: 'idle', updatedAt: 1 };
  expect(await looksAfter('personas', jim)).toBe(2);
  expect(await looksAfter('personas', { ...jim, lifecycleState: 'busy', updatedAt: 2 })).toBe(1);
  expect(await looksAfter('personas', { ...jim, lifecycleState: 'disabled' })).toBe(2);
  expect(await looksAfter('personas', { ...jim, roleVersionId: 'another role' })).toBe(2);
  expect(await looksAfter('personas', { ...jim, composition: { appRefs: ['calendar'] } })).toBe(2);
  expect(await looksAfter('personas')).toBe(2);
  expect(await looksAfter('personas', jim)).toBe(2);
}));
