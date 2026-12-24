/** A regular job rests in a workspace in which nothing was saved since it ran last. */
import { lookWhenSaved } from '@/utils/storage/lookWhenSaved';
import { tellStoredChange } from '@/utils/storage/storedChanges';
import { runWithWorkspace } from '@/utils/workspace';

const HOUR = 60 * 60_000;
const look = jest.fn(async () => {});
let workspaces = 0;
let workspace = '';
const job = (name = 'tidy up', where = workspace) => runWithWorkspace(where, () => lookWhenSaved(name, look));
const save = (where = workspace) => runWithWorkspace(where, () => tellStoredChange('notes', 'one', {}));

beforeEach(() => {
  jest.useFakeTimers();
  look.mockReset().mockResolvedValue(undefined);
  workspace = `quiet-${++workspaces}`;
});
afterEach(() => { jest.useRealTimers(); });

it('looks again after a save in the same workspace, and else once a day', async () => {
  await job();
  jest.setSystemTime(Date.now() + 23 * HOUR);
  save('another');
  await job();
  expect(look).toHaveBeenCalledTimes(1);
  save();
  await job();
  expect(look).toHaveBeenCalledTimes(2);
  jest.setSystemTime(Date.now() + 24 * HOUR);
  await job();
  expect(look).toHaveBeenCalledTimes(3);
});

it('is not woken by what it saves itself, but the other jobs are', async () => {
  await job('another job');
  look.mockImplementationOnce(async () => { save(); });
  await job();
  await job();
  expect(look).toHaveBeenCalledTimes(2);
  await job('another job');
  expect(look).toHaveBeenCalledTimes(3);
});

it('looks again the next time after it failed', async () => {
  look.mockRejectedValueOnce(new Error('busy'));
  await expect(job()).rejects.toThrow('busy');
  await job();
  expect(look).toHaveBeenCalledTimes(2);
});
