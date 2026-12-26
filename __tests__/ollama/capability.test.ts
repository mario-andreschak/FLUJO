import { offersFor, suggestModel } from '@/backend/services/ollama/capability';
import { findOllama } from '@/backend/services/ollama';
import { isOnThisComputer } from '@/utils/paths';

const GB = 1024 * 1024 * 1024;
const offered = (ramGB: number, gpu: Parameters<typeof offersFor>[0]['gpu'] = null) =>
  offersFor({ totalRamBytes: ramGB * GB, gpu }).map(({ model, isQuick }) => [model, isQuick]);

describe('the AIs a computer can run itself', () => {
  it('offers the best one that fits the memory and the next smaller one', () => {
    expect(offered(8)).toEqual([['qwen3.5:2b', false]]);
    expect(offered(16)).toEqual([['qwen3.5:4b', false], ['qwen3.5:2b', false]]);
    expect(offered(32)).toEqual([['nemotron-3.5-lightning:30b', false], ['qwen3.5:9b', false]]);
  });

  it('offers nothing to a computer that is too small, instead of an AI that forgets', () => {
    expect(offered(4)).toEqual([]);
    expect(suggestModel({ totalRamBytes: 4 * GB })).toBeNull();
  });

  it('begins with the one that answers quickly on the graphics card', () => {
    expect(offered(64, { vendor: 'nvidia', vramBytes: 16 * GB })).toEqual([['qwen3.5:9b', true], ['qwen4:35b-a3b', false]]);
    expect(offered(16, { vendor: 'nvidia', vramBytes: 24 * GB })[0]).toEqual(['nemotron-3.5-lightning:30b', true]);
  });

  it('knows that a Mac shares its memory with the graphics', () => {
    expect(offered(16, { vendor: 'apple', vramBytes: 16 * GB })).toEqual([['qwen3.5:4b', true], ['qwen3.5:2b', true]]);
  });

  it('never needs more than the computer has', () => {
    for (let ramGB = 1; ramGB <= 256; ramGB += 1) {
      for (const { memoryBytes } of offersFor({ totalRamBytes: ramGB * GB, gpu: null })) {
        expect(memoryBytes).toBeLessThan(ramGB * GB);
      }
    }
  });
});

describe('the computer Ollama runs on', () => {
  const { FLUJO_OLLAMA_URL, FLUJO_CONTAINER } = process.env;
  const realFetch = global.fetch;
  beforeEach(() => {
    delete process.env.FLUJO_OLLAMA_URL;
    delete process.env.FLUJO_CONTAINER;
  });
  afterEach(() => { global.fetch = realFetch; });
  afterAll(() => {
    if (FLUJO_OLLAMA_URL !== undefined) process.env.FLUJO_OLLAMA_URL = FLUJO_OLLAMA_URL;
    if (FLUJO_CONTAINER !== undefined) process.env.FLUJO_CONTAINER = FLUJO_CONTAINER;
  });

  it.each([
    ['http://127.0.0.1:11434', true, true],
    ['http://host.docker.internal:11434', true, true],
    ['http://gpu-box:11434', false, true],
    ['http://192.168.1.20:11434', false, false],
    ['https://ollama.example.com', false, false],
  ])('%s is this one: %s, and for a container: %s', (address, isHere, isBesideContainer) => {
    expect(isOnThisComputer(address)).toBe(isHere);
    process.env.FLUJO_CONTAINER = '1';
    expect(isOnThisComputer(address)).toBe(isBesideContainer);
  });

  it('is found from inside a container on the computer around it, and later in the container itself', async () => {
    process.env.FLUJO_CONTAINER = '1';
    let running = 'nowhere';
    global.fetch = jest.fn(async (address: string) => {
      if (!address.startsWith(running)) throw new TypeError('fetch failed');
      return Response.json({ models: [] });
    }) as unknown as typeof fetch;
    expect(await findOllama()).toBe('http://host.docker.internal:11434');
    running = 'http://localhost:11434';
    expect(await findOllama()).toBe('http://localhost:11434');
    process.env.FLUJO_OLLAMA_URL = 'http://192.168.1.20:11434/';
    expect(await findOllama()).toBe('http://192.168.1.20:11434');
  });
});
