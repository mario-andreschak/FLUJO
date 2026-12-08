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
      await expect(storage!.setGlobalEnvVars({ A: { value: '1', metadata: { isSecret: false } } })).rejects.toThrow('App is locked');
      await expect(storage!.deleteGlobalEnvVar('A')).rejects.toThrow('App is locked');
    });
  });
});
