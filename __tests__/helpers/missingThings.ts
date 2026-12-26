import type { GoneThing } from '@/shared/types/gone';

/** What "Recently deleted" still has. Everything else a page asks about was never there. */
export const recentlyDeleted: GoneThing[] = [];

export function answerMissing(address: string): { gone: GoneThing[] } | undefined {
  const { pathname, searchParams } = new URL(address, 'http://localhost');
  if (pathname !== '/api/missing') return undefined;
  const kind = searchParams.get('kind') as GoneThing['kind'];
  return { gone: searchParams.getAll('id').map(id => recentlyDeleted.find(thing => thing.kind === kind && thing.id === id) ?? { kind, id, name: '' }) };
}

/** The same `fetch`, which also answers what became of things that are not here. */
export function withMissing(others: typeof fetch): typeof fetch {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const answer = answerMissing(String(input));
    return answer ? { ok: true, status: 200, json: async () => answer } as Response : others(input, init);
  }) as typeof fetch;
}

afterEach(() => { recentlyDeleted.length = 0; });
