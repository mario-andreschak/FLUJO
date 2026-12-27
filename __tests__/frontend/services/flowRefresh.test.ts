import { flowService } from '@/frontend/services/flow';

it('refreshes the gallery after a Persona endpoint creates a Flow outside the browser cache', async () => {
  const previousFetch = global.fetch;
  const original = { id: 'existing-flow', name: 'Existing Flow', nodes: [], edges: [] };
  const created = { id: 'persona-core', name: 'Frederik Core', nodes: [], edges: [] };
  const fetchMock = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => [original] })
    .mockResolvedValueOnce({ ok: true, json: async () => [original, created] });
  global.fetch = fetchMock;
  try {
    expect(await flowService.loadFlows({ refresh: true })).toEqual([original]);
    expect(await flowService.loadFlows()).toEqual([original]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await flowService.loadFlows({ refresh: true })).toEqual([original, created]);
    expect(await flowService.getFlow(created.id)).toEqual(created);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    global.fetch = previousFetch;
  }
});

describe('a list the server read before a change was saved', () => {
  const previousFetch = global.fetch;
  const before = { id: 'writer', name: 'Writer', nodes: [], edges: [], updatedAt: 1 };
  const after = { ...before, name: 'Writer 2', updatedAt: 2 };
  afterEach(() => { global.fetch = previousFetch; });

  it.each([
    ['a save', () => flowService.saveChanges(before, after)],
    ['a new agent', () => flowService.addFlow({ ...after })],
    ['a star', () => flowService.setFlowLabels('writer', { favorite: true })],
    ['a change made elsewhere', async () => flowService.forgetFlows()],
  ])('is asked for again after %s', async (_change, change) => {
    let answerFirstList: (list: unknown[]) => void = () => {};
    const lists = [new Promise<unknown[]>(resolve => { answerFirstList = resolve; }), Promise.resolve([after])];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => (init?.method ? after : lists.shift()),
    })) as unknown as typeof fetch;

    const loaded = flowService.loadFlows({ refresh: true });
    await change();
    answerFirstList([before]);

    expect(await loaded).toEqual([after]);
    expect(await flowService.loadFlows()).toEqual([after]);
  });

  it('is replaced by the last known list when the server cannot be reached', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => [after] }).mockRejectedValue(new Error('Connection lost'));
    await flowService.loadFlows({ refresh: true });
    expect(await flowService.loadFlows({ refresh: true })).toEqual([after]);
  });
});

it('says that an agent is gone only when the server says so', async () => {
  const previousFetch = global.fetch;
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ error: 'not found' }) })
    .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'Internal server error' }) });
  try {
    expect(await flowService.getFlow('gone')).toBeNull();
    await expect(flowService.getFlow('unreadable')).rejects.toThrow('Internal server error');
  } finally {
    global.fetch = previousFetch;
  }
});
