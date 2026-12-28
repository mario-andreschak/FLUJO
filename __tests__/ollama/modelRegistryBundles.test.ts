import * as startupRegistry from '@/backend/services/ollama/modelRegistry';
import { waitUntil } from '../helpers/waitFor';

it('serializes local model server turns and shares the loaded model across separate module copies', async () => {
  let routeRegistry!: typeof startupRegistry;
  jest.isolateModules(() => {
    routeRegistry = jest.requireActual('@/backend/services/ollama/modelRegistry');
  });

  const root = startupRegistry.normaliseOllamaRoot('http://127.0.0.1:11434/v1');
  let firstEntered = false;
  let secondEntered = false;
  let seenLoadedBySecond: string | null = null;
  let finishFirst!: () => void;
  const firstGate = new Promise<void>(resolve => {
    finishFirst = resolve;
  });

  try {
    startupRegistry.clearRegistry();
    routeRegistry.clearRegistry();

    const firstTurn = startupRegistry.withOllamaLock(root, async () => {
      firstEntered = true;
      await firstGate;
      startupRegistry.setLoadedModel(root, 'first-local-model');
      return 'first-done';
    });

    await waitUntil(() => firstEntered, { waitingFor: 'the startup copy turn to enter the lock' });

    const secondTurn = routeRegistry.withOllamaLock(root, async () => {
      secondEntered = true;
      seenLoadedBySecond = routeRegistry.getLoadedModel(root);
      routeRegistry.setLoadedModel(root, 'second-local-model');
      return 'second-done';
    });

    await Promise.resolve();
    expect(secondEntered).toBe(false);

    finishFirst();
    await expect(Promise.all([firstTurn, secondTurn])).resolves.toEqual(['first-done', 'second-done']);
    expect(seenLoadedBySecond).toBe('first-local-model');
    expect(startupRegistry.getLoadedModel(root)).toBe('second-local-model');
  } finally {
    finishFirst();
    startupRegistry.clearRegistry();
    routeRegistry.clearRegistry();
  }
});
