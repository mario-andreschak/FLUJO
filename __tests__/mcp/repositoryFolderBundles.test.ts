import * as startupRepo from '@/backend/services/mcp/repositoryFolder';
import { waitUntil } from '../helpers/waitFor';

it('queues repository folder mutations one after another across separate module copies', async () => {
  let routeRepo!: typeof startupRepo;
  jest.isolateModules(() => {
    routeRepo = jest.requireActual('@/backend/services/mcp/repositoryFolder');
  });

  const folder = '/tmp/flujo-shared-app-repo';
  const events: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => {
    releaseFirst = resolve;
  });

  try {
    const first = startupRepo.inTurn(folder, async () => {
      events.push('startup:start');
      await firstGate;
      events.push('startup:end');
      return 'resumed-install';
    });

    await waitUntil(() => events.includes('startup:start'), {
      waitingFor: 'the startup copy to enter the folder turn',
    });

    const second = routeRepo.inTurn(folder, async () => {
      events.push('route:start');
      return 'route-update';
    });

    await Promise.resolve();
    expect(events).toEqual(['startup:start']);

    releaseFirst();
    await expect(Promise.all([first, second])).resolves.toEqual(['resumed-install', 'route-update']);
    expect(events).toEqual(['startup:start', 'startup:end', 'route:start']);
  } finally {
    releaseFirst();
  }
});
