import { act, render, screen, waitFor } from '@testing-library/react';

import { StorageProvider, useStorage } from '@/frontend/contexts/StorageContext';
import { StorageKey } from '@/utils/storage';

function SettingsProbe() {
  const { settings, settingsHydrated } = useStorage();
  return (
    <pre data-testid="settings">
      {JSON.stringify({ settings, settingsHydrated })}
    </pre>
  );
}

function SaveProbe({ onReady }: { onReady: (save: ReturnType<typeof useStorage>['updateSettings']) => void }) {
  const { settings, settingsHydrated, settingsSaveProblem, updateSettings } = useStorage();
  onReady(updateSettings);
  return <pre data-testid="save">{JSON.stringify({ settings, settingsHydrated, settingsSaveProblem })}</pre>;
}

function response(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
  } as Response;
}

describe('StorageProvider fresh-install defaults', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('persists the fresh-install defaults when settings are absent', async () => {
    const fetchMock = jest.fn(async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const url = String(input);
      if (url === '/api/init') return response({ success: true });
      if (url === '/api/encryption/secure') return response({ initialized: true });
      if (url === '/api/env?includeSecrets=false') return response({ variables: {} });
      if (url.startsWith('/api/storage?')) return response({ value: null });
      if (url === '/api/storage' && init?.method === 'POST') return response({ success: true });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    global.fetch = fetchMock as typeof fetch;

    render(
      <StorageProvider>
        <SettingsProbe />
      </StorageProvider>,
    );

    await waitFor(() => {
      const value = JSON.parse(screen.getByTestId('settings').textContent ?? '{}');
      expect(value.settingsHydrated).toBe(true);
      expect(value.settings).toEqual({ speech: { enabled: true }, update: { checkOnStartup: false } });
    });

    const settingsWrite = fetchMock.mock.calls.find(([input, init]) => (
      String(input) === '/api/storage' && init?.method === 'POST'
    ));
    expect(settingsWrite).toBeDefined();
    expect(JSON.parse(String(settingsWrite?.[1]?.body))).toEqual({
      key: StorageKey.SPEECH_SETTINGS,
      value: { speech: { enabled: true }, update: { checkOnStartup: false } },
    });
  });

  it('tells why a change was not saved and goes back to the saved settings', async () => {
    const saved = { speech: { enabled: true }, mcp: { folderAccess: 'always' } };
    let answer = response({ code: 'WORKSPACE_ADMIN_REQUIRED' }, false);
    global.fetch = jest.fn(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      if (url === '/api/encryption/secure') return response({ initialized: true });
      if (url === '/api/env?includeSecrets=false') return response({ variables: {} });
      if (url.startsWith('/api/storage?')) return response({ value: saved });
      if (url === '/api/storage' && init?.method === 'POST') return answer;
      return response({ success: true });
    }) as typeof fetch;
    let save!: ReturnType<typeof useStorage>['updateSettings'];
    render(<StorageProvider><SaveProbe onReady={update => { save = update; }} /></StorageProvider>);
    const shown = () => JSON.parse(screen.getByTestId('save').textContent ?? '{}');
    await waitFor(() => expect(shown().settingsHydrated).toBe(true));

    await act(async () => save({ speech: { enabled: true }, mcp: { folderAccess: 'off' } }));
    expect(shown()).toMatchObject({ settings: saved, settingsSaveProblem: 'admin' });

    answer = response({ error: 'Failed to save data' }, false);
    await act(async () => save({ speech: { enabled: false } }));
    expect(shown()).toMatchObject({ settings: saved, settingsSaveProblem: 'failed' });

    answer = response({ success: true });
    await act(async () => save({ speech: { enabled: false } }));
    expect(shown().settings).toEqual({ speech: { enabled: false } });
    expect(shown().settingsSaveProblem).toBeUndefined();
  });

  it('puts a person\'s own change on top of what an admin saved meanwhile, and shows only the newest answer', async () => {
    let saved: Record<string, unknown> = { speech: { enabled: true }, mcp: { folderAccess: 'always' } };
    const refusals: Array<() => void> = [];
    let holdRefusals = false;
    global.fetch = jest.fn(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      if (url === '/api/encryption/secure') return response({ initialized: true });
      if (url === '/api/env?includeSecrets=false') return response({ variables: {} });
      if (url.startsWith('/api/storage?')) return response({ value: saved });
      if (url === '/api/storage' && init?.method === 'POST') {
        const { value } = JSON.parse(String(init.body));
        if (value.mcp.folderAccess !== (saved.mcp as { folderAccess: string }).folderAccess) {
          if (holdRefusals) await new Promise<void>(resolve => { refusals.push(resolve); });
          return response({ code: 'WORKSPACE_ADMIN_REQUIRED' }, false);
        }
        saved = value;
      }
      return response({ success: true });
    }) as typeof fetch;
    let save!: ReturnType<typeof useStorage>['updateSettings'];
    render(<StorageProvider><SaveProbe onReady={update => { save = update; }} /></StorageProvider>);
    const shown = () => JSON.parse(screen.getByTestId('save').textContent ?? '{}');
    await waitFor(() => expect(shown().settingsHydrated).toBe(true));

    saved = { ...saved, mcp: { folderAccess: 'off', lazyStart: true } };
    await act(async () => save({ speech: { enabled: false }, mcp: { folderAccess: 'always' } }));
    expect(saved).toEqual({ speech: { enabled: false }, mcp: { folderAccess: 'off', lazyStart: true } });
    expect(shown().settings).toEqual(saved);
    expect(shown().settingsSaveProblem).toBeUndefined();

    holdRefusals = true;
    let older!: Promise<void>;
    act(() => { older = save({ speech: { enabled: false }, mcp: { folderAccess: 'always' } }); });
    await act(async () => save({ speech: { enabled: true }, mcp: { folderAccess: 'off', lazyStart: true } }));
    await waitFor(() => expect(refusals).toHaveLength(1));
    holdRefusals = false;
    await act(async () => { refusals[0](); await older; });
    expect(shown().settingsSaveProblem).toBeUndefined();
  });

  it('loads existing settings without merging or rewriting new defaults', async () => {
    const storedSettings = {
      speech: { enabled: false },
      update: { checkOnStartup: true },
      context: { compactionThresholdPercent: 60 },
    };
    const fetchMock = jest.fn(async (
      input: Parameters<typeof fetch>[0],
    ) => {
      const url = String(input);
      if (url === '/api/init') return response({ success: true });
      if (url === '/api/encryption/secure') return response({ initialized: true });
      if (url === '/api/env?includeSecrets=false') return response({ variables: {} });
      if (url.startsWith('/api/storage?')) return response({ value: storedSettings });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    global.fetch = fetchMock as typeof fetch;

    render(
      <StorageProvider>
        <SettingsProbe />
      </StorageProvider>,
    );

    await waitFor(() => {
      const value = JSON.parse(screen.getByTestId('settings').textContent ?? '{}');
      expect(value.settingsHydrated).toBe(true);
      expect(value.settings).toEqual(storedSettings);
    });

    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/storage',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
