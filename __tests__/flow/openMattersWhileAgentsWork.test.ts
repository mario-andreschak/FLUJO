/** Agents with memory save something all the time. Whoever opens FLUJO meanwhile does not wait until they rest. */
import { listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import { missingMatters } from '@/backend/services/pendingInputs/missingThings';
import { runWithWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';

jest.mock('@/backend/services/pendingInputs/missingThings', () => ({ missingMatters: jest.fn() }));

it('answers while agents change without a pause, and looks once more for all changes together', () => runWithWorkspace(`open-matters-while-agents-work-${process.pid}`, async () => {
  let isAtWork = true;
  let looks = 0;
  jest.mocked(missingMatters).mockImplementation(async () => {
    looks += 1;
    if (isAtWork) for (let change = 0; change < 50; change += 1) tellChange('personas');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    return { matters: [], onlyHere: new Set() };
  });
  const look = () => listOpenMatters({ personas: true, machines: false });
  await look();
  await Promise.all([look(), look()]);

  isAtWork = false;
  await look();
  const looksBefore = looks;
  for (let change = 0; change < 50; change += 1) tellChange('agents');
  await look();
  expect(looks - looksBefore).toBe(2);
}));
