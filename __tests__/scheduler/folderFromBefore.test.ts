/** @jest-environment node */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { addProject, bindChatProject, getChatProject } from '@/backend/services/projects/projectStore';
import { getSchedulerService } from '@/backend/services/scheduler';
import { takeToFolderOf } from '@/backend/services/scheduler/choicesOfAutomation';
import { appendRunRecords } from '@/backend/services/scheduler/runHistory';
import type { PlannedExecution, RunRecord } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';

jest.mock('@/utils/logger', () => ({ ...jest.requireActual('@/utils/logger'), createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));

it('automations of an older FLUJO keep the folder their runs worked in, not the one that was chosen last', () => runWithWorkspace(`folder-from-before-${process.pid}`, async () => {
  const [reports, last] = ['reports', 'last'].map(name => path.join(process.env.FLUJO_DATA_DIR!, `folder-from-before-${name}`));
  for (const folder of [reports, last]) {
    await mkdir(folder, { recursive: true });
    await addProject(folder);
  }
  const at = '2026-12-01T00:00:00.000Z';
  const old = { id: 'worked', name: 'Report', enabled: false, flowId: 'agent', prompt: 'Write it.', trigger: { type: 'schedule', cron: '0 9 * * 1' }, createdAt: at, updatedAt: at } as PlannedExecution;
  await saveItem(StorageKey.PLANNED_EXECUTIONS, { version: 1, paused: false, executions: [
    old, { ...old, id: 'never-ran' }, { ...old, id: 'chosen', workFolder: last },
  ] });
  await bindChatProject('first-run', reports);
  await appendRunRecords('worked', ['first-run', 'run-without-a-tool'].map(conversationId => ({ runId: conversationId, conversationId, firedAt: at, status: 'completed', triggerSummary: '' }) satisfies RunRecord));

  await takeToFolderOf(old, 'run-while-flujo-starts');
  expect((await getChatProject('run-while-flujo-starts'))?.path).toBe(reports);

  await getSchedulerService().start();
  const folderOf = async (id: string) => (await getSchedulerService().get(id))?.workFolder;
  expect(await folderOf('worked')).toBe(reports);
  expect(await folderOf('never-ran')).toBeNull();
  expect(await folderOf('chosen')).toBe(last);
}));
