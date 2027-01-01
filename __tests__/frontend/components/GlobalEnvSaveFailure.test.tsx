import { act, render, waitFor } from '@testing-library/react';

import { StorageProvider, useStorage } from '@/frontend/contexts/StorageContext';

function response(body: unknown, ok = true, status = ok ? 200 : 500): Response {
  return { ok, status, json: async () => body } as Response;
}

let storage: ReturnType<typeof useStorage> | null = null;
function Probe() {
  storage = useStorage();
  return null;
}

describe('global variable saves that the server refuses (#1509)', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    storage = null;
  });

  it('report the failure to the caller instead of looking saved', async () => {
    global.fetch = jest.fn(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      if (url === '/api/env' && init?.method === 'POST') return response({ error: 'App is locked' }, false, 423);
      if (url === '/api/init') return response({ success: true });
      if (url === '/api/encryption/secure') return response({ initialized: true });
      if (url === '/api/env?includeSecrets=false') return response({ variables: {} });
      if (url.startsWith('/api/storage')) return response({ value: null });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    render(<StorageProvider><Probe /></StorageProvider>);
    await waitFor(() => expect(storage).not.toBeNull());

    await act(async () => {
      await expect(storage!.setGlobalEnvVars({ A: { value: '1', metadata: { isSecret: false } } }, { seen: {} })).rejects.toThrow('App is locked');
    });
  });
});

describe('global variable saves that succeed (#1509)', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    storage = null;
  });

  it('keep unchanged secrets on screen and show a renamed one under both names until the old one is removed', async () => {
    const loaded = {
      KEEP_SECRET: { value: '********', metadata: { isSecret: true }, revision: 'k1' },
      OLD_NAME: { value: '********', metadata: { isSecret: true }, revision: 'o1' },
    };
    let stored: Record<string, unknown> = loaded;
    const asked: unknown[] = [];
    global.fetch = jest.fn(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      if (url === '/api/env' && init?.method === 'POST') {
        const { variables, remove, seen } = JSON.parse(String(init.body));
        asked.push(seen);
        const { [remove[0]]: _removed, ...left } = { ...stored, ...variables };
        stored = left;
        return response({ success: true, variables: stored });
      }
      if (url === '/api/init') return response({ success: true });
      if (url === '/api/encryption/secure') return response({ initialized: true });
      if (url === '/api/env?includeSecrets=false') return response({ variables: loaded });
      if (url.startsWith('/api/storage')) return response({ value: null });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    render(<StorageProvider><Probe /></StorageProvider>);
    await waitFor(() => expect(Object.keys(storage?.globalEnvVars ?? {})).toHaveLength(2));

    await act(async () => {
      await storage!.setGlobalEnvVars({ NEW_NAME: { value: 'masked:********', metadata: { isSecret: true } } }, { renames: { NEW_NAME: 'OLD_NAME' }, seen: storage!.globalEnvVars });
    });
    expect(Object.keys(storage!.globalEnvVars).sort()).toEqual(['KEEP_SECRET', 'NEW_NAME', 'OLD_NAME']);

    await act(async () => {
      await storage!.setGlobalEnvVars({}, { removed: ['OLD_NAME'], seen: storage!.globalEnvVars });
    });
    expect(Object.keys(storage!.globalEnvVars).sort()).toEqual(['KEEP_SECRET', 'NEW_NAME']);
    expect(asked).toEqual([{ NEW_NAME: null }, { OLD_NAME: 'o1' }]);
  });
});

describe('a page that opens while FLUJO is starting', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    storage = null;
  });

  it('shows the saved variables and settings before the start is done', async () => {
    global.fetch = jest.fn((input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url === '/api/init') return new Promise<Response>(() => {});
      if (url === '/api/encryption/secure') return Promise.resolve(response({ initialized: true }));
      if (url === '/api/env?includeSecrets=false') return Promise.resolve(response({ variables: { CITY: { value: 'Bern', metadata: { isSecret: false } } } }));
      return Promise.resolve(response({ value: null }));
    }) as typeof fetch;
    render(<StorageProvider><Probe /></StorageProvider>);
    await waitFor(() => expect(storage?.settingsHydrated).toBe(true));
    expect(Object.keys(storage!.globalEnvVars)).toEqual(['CITY']);
    expect(storage!.isLoading).toBe(false);
  });
});
