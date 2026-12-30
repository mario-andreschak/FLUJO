import { normaliseOllamaRoot, withOllamaLock, getLoadedModel, setLoadedModel, clearRegistry } from '../../src/backend/services/ollama/modelRegistry';
import { oneOllamaModelAtATime } from '../../src/backend/execution/flow/handlers/oneOllamaModelAtATime';
import type { Model } from '../../src/shared/types/model';
import { nextTurn } from '../helpers/waitFor';

beforeEach(() => clearRegistry());

describe('normaliseOllamaRoot', () => {
  it('strips /v1 suffix', () => {
    expect(normaliseOllamaRoot('http://localhost:11434/v1')).toBe('http://localhost:11434');
  });
  it('strips /v1/ suffix', () => {
    expect(normaliseOllamaRoot('http://localhost:11434/v1/')).toBe('http://localhost:11434');
  });
  it('leaves bare root unchanged', () => {
    expect(normaliseOllamaRoot('http://192.168.1.10:11434')).toBe('http://192.168.1.10:11434');
  });
});

describe('registry read/write', () => {
  it('returns null when empty', () => {
    expect(getLoadedModel('http://localhost:11434')).toBeNull();
  });
  it('stores and retrieves model name', () => {
    setLoadedModel('http://localhost:11434', 'llama3.2:3b');
    expect(getLoadedModel('http://localhost:11434')).toBe('llama3.2:3b');
  });
});

describe('withOllamaLock', () => {
  function heldUntilReleased() {
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    return { release, released };
  }

  it('serialises concurrent calls on the same root', async () => {
    const root = 'http://localhost:11434';
    const first = heldUntilReleased();
    const order: string[] = [];
    const p1 = withOllamaLock(root, async () => {
      order.push('1 started');
      await first.released;
      order.push('1 finished');
    });
    const p2 = withOllamaLock(root, async () => {
      order.push('2');
    });
    await nextTurn();
    expect(order).toEqual(['1 started']);
    first.release();
    await Promise.all([p1, p2]);
    expect(order).toEqual(['1 started', '1 finished', '2']);
  });

  it('lets a model that Ollama only passes on answer at once, and leaves the loaded one in memory', async () => {
    const root = 'http://localhost:11434';
    setLoadedModel(root, 'qwen3.5:9b');
    const local = heldUntilReleased();
    const working = withOllamaLock(root, () => local.released);
    const cloud = { id: 'cloud', name: 'my-writer', passedOnTo: 'ollama.com', provider: 'ollama', baseUrl: `${root}/v1`, ApiKey: '' } as Model;
    const answer = oneOllamaModelAtATime(cloud, async () => 'answered', { beforeNoting: async () => undefined });
    expect(await Promise.race([answer, nextTurn()])).toBe('answered');
    expect(getLoadedModel(root)).toBe('qwen3.5:9b');
    local.release();
    await working;
  });

  it('allows concurrent calls on different roots', async () => {
    const host1 = heldUntilReleased();
    const finished: string[] = [];
    const p1 = withOllamaLock('http://host1:11434', async () => {
      await host1.released;
      finished.push('host1');
    });
    const p2 = withOllamaLock('http://host2:11434', async () => {
      finished.push('host2');
    });
    // host2 finishes while host1 still holds its own lock.
    await Promise.race([p2, nextTurn()]);
    expect(finished).toEqual(['host2']);
    host1.release();
    await Promise.all([p1, p2]);
    expect(finished).toEqual(['host2', 'host1']);
  });
});
