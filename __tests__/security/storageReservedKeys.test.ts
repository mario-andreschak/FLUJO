import { NextRequest } from 'next/server';

jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: <T,>(handler: T) => handler,
}));

jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: jest.fn(async () => null),
}));

const loadItemMock = jest.fn();
const saveItemMock = jest.fn();
const clearItemMock = jest.fn();
jest.mock('@/utils/storage/backend', () => ({
  loadItem: (...args: unknown[]) => loadItemMock(...(args as [])),
  saveItem: (...args: unknown[]) => saveItemMock(...(args as [])),
  clearItem: (...args: unknown[]) => clearItemMock(...(args as [])),
  inItemTurn: (_key: string, change: (save: typeof saveItemMock) => unknown) => change(saveItemMock),
}));

import { DELETE, GET, POST } from '@/app/api/storage/route';
import { StorageKey } from '@/shared/types/storage';

/** What FLUJO's own page keeps through this route. Everything else has a route of its own that knows what it holds. */
const PAGE_KEYS: string[] = ['theme', 'living_world_enabled', 'speech_settings'];

function request(method: string, key: string): NextRequest {
  const url = `http://localhost:4200/api/storage?key=${encodeURIComponent(key)}`;
  return new NextRequest(url, {
    method,
    headers: { host: 'localhost:4200', 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: JSON.stringify({ key, value: { replaced: true } }) } : {}),
  });
}

describe('what the page may keep through /api/storage', () => {
  beforeEach(() => {
    loadItemMock.mockReset().mockResolvedValue(null);
    saveItemMock.mockReset();
    clearItemMock.mockReset();
  });

  it('answers 400 for a body or default value it cannot read', async () => {
    const post = (body: string) => POST(new NextRequest('http://localhost:4200/api/storage', { method: 'POST', body }));
    for (const body of ['null', '[]', '"text"', '{']) expect((await post(body)).status).toBe(400);
    const get = await GET(new NextRequest('http://localhost:4200/api/storage?key=theme&defaultValue=%7B'));
    expect(get.status).toBe(400);
    expect(loadItemMock).not.toHaveBeenCalled();
  });

  it.each(PAGE_KEYS)('reads, saves and clears %s for the page', async (key) => {
    for (const answer of [await GET(request('GET', key)), await POST(request('POST', key)), await DELETE(request('DELETE', key))]) {
      expect(answer.status).toBe(200);
    }
  });

  it.each([...Object.values(StorageKey).filter((key) => !PAGE_KEYS.includes(key)), 'no_such_key'])(
    'refuses raw GET/POST/DELETE access to %s',
    async (key) => {
      expect((await GET(request('GET', key))).status).toBe(400);
      expect((await POST(request('POST', key))).status).toBe(400);
      expect((await DELETE(request('DELETE', key))).status).toBe(400);
      expect(loadItemMock).not.toHaveBeenCalled();
      expect(saveItemMock).not.toHaveBeenCalled();
      expect(clearItemMock).not.toHaveBeenCalled();
    },
  );
});
