import { PersonaRuntimeLockTimeoutError } from '@/backend/services/enduringAgents/runtimeLock';
import { withPackageOperation } from '@/backend/services/packages/packageOperations';

const mockLock = jest.fn();
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  ...jest.requireActual('@/backend/services/enduringAgents/runtimeLock'),
  withWorkspaceRuntimeLock: (name: string, task: () => Promise<unknown>) => mockLock(name, task),
}));
beforeEach(() => { mockLock.mockReset().mockImplementation((_name: string, task: () => Promise<unknown>) => task()); });
const busy = () => new PersonaRuntimeLockTimeoutError('package');

it('waits as long as another FLUJO changes the package', async () => {
  mockLock.mockRejectedValueOnce(busy()).mockRejectedValueOnce(busy());
  await expect(withPackageOperation('helpers', async () => 'installed')).resolves.toBe('installed');
  expect(mockLock).toHaveBeenCalledTimes(3);
});

it('never does the work twice, also when something in it waited too long', async () => {
  const work = jest.fn(async () => { throw busy(); });
  await expect(withPackageOperation('helpers', work)).rejects.toThrow(PersonaRuntimeLockTimeoutError);
  expect(work).toHaveBeenCalledTimes(1);
});

it('lets a package be deleted on a disk without room, and keeps what was done when only the turn could not be ended', async () => {
  mockLock.mockRejectedValueOnce(Object.assign(new Error('no space'), { code: 'ENOSPC' }));
  await expect(withPackageOperation('helpers', async () => 'deleted')).resolves.toBe('deleted');
  mockLock.mockImplementationOnce(async (_name: string, task: () => Promise<unknown>) => { await task(); throw new Error('the lock is gone'); });
  await expect(withPackageOperation('helpers', async () => 'installed')).resolves.toBe('installed');
});
