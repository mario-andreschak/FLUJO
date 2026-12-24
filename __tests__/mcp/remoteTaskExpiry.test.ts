/** A task of an app that its server no longer keeps is marked as expired, without opening the tasks that ended. */
import { promises as fs } from 'node:fs';
import { expireMcpRemoteTasks } from '@/backend/services/mcp/remoteTaskStore';
import { MCP_REMOTE_TASK_COLLECTION } from '@/shared/types/mcp/taskRecords';
import { loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';

it('marks a task as expired once its time is over', () => runWithWorkspace('remote-task-expiry', async () => {
  const save = (recordId: string, task: object) => saveCollectionItem(MCP_REMOTE_TASK_COLLECTION, recordId, { recordId, createdAt: 1, ...task });
  await save('ended', { status: 'completed', expiresAt: 1_000 });
  await save('endless', { status: 'working' });
  await save('late', { status: 'working', expiresAt: 1_000 });
  expect(await expireMcpRemoteTasks(999)).toEqual({ expired: 0 });

  const opened = jest.spyOn(fs, 'readFile');
  expect(await expireMcpRemoteTasks(1_000)).toEqual({ expired: 1 });
  expect(opened.mock.calls.map(([file]) => String(file)).filter((file) => /(ended|endless)\.json$/.test(file))).toEqual([]);
  opened.mockRestore();
  expect(await loadCollectionItem(MCP_REMOTE_TASK_COLLECTION, 'late', null)).toMatchObject({ status: 'failed', diagnostic: 'expired' });
  expect(await expireMcpRemoteTasks(2_000)).toEqual({ expired: 0 });
}));
