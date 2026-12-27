/** @jest-environment node */
import fs from 'node:fs/promises';
import path from 'node:path';
import { GET, POST } from '@/app/api/flow/built-in/route';
import { flowService } from '@/backend/services/flow';
import { DEFAULT_FLUJO_AGENT_ID, ensureDefaultFlujoAgent } from '@/backend/services/flow/defaultAgent';
import { deleteFlowAndMoveUses } from '@/backend/services/flow/flowDeletion';
import { deleteTrashItemForGood } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { useTemporaryDataDir } from '../accounts/helpers';

let restore: () => Promise<void>;
beforeEach(async () => {
  const folder = await useTemporaryDataDir();
  restore = folder.restore;
  await fs.mkdir(path.join(folder.dir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
  await flowService.reloadFlows();
  await ensureDefaultFlujoAgent();
});
afterEach(() => restore());

const names = async () => (await flowService.reloadFlows()).map(({ id, description }) => [id, description]);
const call = async (method: typeof GET) => (await method()).json();

/** Deletes the agent as the person had it, and starts FLUJO again. */
async function deleteAndRestart(): Promise<string> {
  const agent = (await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID))!;
  await flowService.saveFlow({ ...agent, description: 'Mine' });
  const outcome = await deleteFlowAndMoveUses(DEFAULT_FLUJO_AGENT_ID, null, null);
  await flowService.reloadFlows();
  await ensureDefaultFlujoAgent();
  return (outcome as { deleted: { trashId: string } }).deleted.trashId;
}

it('stays deleted after a restart, and Undo brings back one', async () => {
  const trashId = await deleteAndRestart();
  expect(await names()).toEqual([]);
  await restoreDeletedEntity(trashId);
  expect(await names()).toEqual([[DEFAULT_FLUJO_AGENT_ID, 'Mine']]);
});

it('comes back as it was for whoever wants to ask it', async () => {
  await deleteAndRestart();
  expect(await call(GET)).toEqual({ isDeleted: true });
  expect(await call(POST)).toEqual({ isDeleted: false });
  await call(POST);
  expect(await names()).toEqual([[DEFAULT_FLUJO_AGENT_ID, 'Mine']]);
  expect(await call(GET)).toEqual({ isDeleted: false });
});

it('is made anew when the trash let go of it', async () => {
  await deleteTrashItemForGood(await deleteAndRestart());
  await call(POST);
  expect(await names()).toEqual([[DEFAULT_FLUJO_AGENT_ID, undefined]]);
});
