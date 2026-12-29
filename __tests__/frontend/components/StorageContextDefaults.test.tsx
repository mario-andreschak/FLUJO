import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { SwitchRow } from '@/frontend/components/Settings/SavedRow';
import { StorageProvider, useStorage } from '@/frontend/contexts/StorageContext';
import { __resetWorkspaceSelectionForTests, getSelectedWorkspace, setSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { mergeChanges } from '@/shared/utils/mergeChanges';
import { StorageKey } from '@/utils/storage';

function SettingsProbe() {
  const { settings, settingsHydrated, globalEnvVars } = useStorage();
  return (
    <pre data-testid="settings">
      {JSON.stringify({ settings, settingsHydrated, globalEnvVars })}
    </pre>
  );
}

function SaveProbe({ onReady }: { onReady: (save: ReturnType<typeof useStorage>['updateSettings']) => void }) {
  const { settings, settingsHydrated, updateSettings } = useStorage();
  onReady(updateSettings);
  return <pre data-testid="save">{JSON.stringify({ settings, settingsHydrated })}</pre>;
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
    __resetWorkspaceSelectionForTests();
    global.fetch = originalFetch;
  });

  it('persists the fresh-install defaults when settings are absent', async () => {
    const fetchMock = jest.fn(async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const url = String(input);
      if (url === '/api/init') return response({ success: true });
      if (url === '/api/encryption/secure') return response({ initialized: false });
      if (url === '/api/env?includeSecrets=false') return response({ variables: {} });
      if (url.startsWith('/api/storage?')) return response({ value: null });
      if (url === '/api/storage' && init?.method === 'POST') return response({ value: JSON.parse(String(init.body)).value });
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
      expect(value.settings).toEqual({ speech: { enabled: true } });
    });

    // Nothing is saved yet that a key could protect, so nobody is told to protect it with a password.
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain('/api/encryption/secure');
    const settingsWrite = fetchMock.mock.calls.find(([input, init]) => (
      String(input) === '/api/storage' && init?.method === 'POST'
    ));
    expect(settingsWrite).toBeDefined();
    expect(JSON.parse(String(settingsWrite?.[1]?.body))).toEqual({
      key: StorageKey.SPEECH_SETTINGS,
      base: { speech: { enabled: true } },
      value: { speech: { enabled: true } },
    });
  });

  it('has the settings while the values are still on their way', async () => {
    global.fetch = jest.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url === '/api/encryption/secure') return new Promise<Response>(() => {});
      if (url.startsWith('/api/storage?')) return response({ value: { speech: { enabled: false } } });
      return response({ success: true });
    }) as typeof fetch;
    render(<StorageProvider><SettingsProbe /></StorageProvider>);
    await waitFor(() => expect(screen.getByTestId('settings')).toHaveTextContent('"settingsHydrated":true'));
  });

  it('fails with the reason when a change was not saved, and keeps showing the saved settings', async () => {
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

    await act(async () => {
      await expect(save((now) => ({ ...now, mcp: { folderAccess: 'off' } })))
        .rejects.toMatchObject({ code: 'WORKSPACE_ADMIN_REQUIRED' });
    });
    expect(shown().settings).toEqual(saved);

    answer = response({ error: 'Failed to save data' }, false);
    await act(async () => { await expect(save((now) => ({ ...now, speech: { enabled: false } }))).rejects.toMatchObject({ status: 500 }); });
    expect(shown().settings).toEqual(saved);

    answer = response({ value: { ...saved, speech: { enabled: false } } });
    await act(async () => save((now) => ({ ...now, speech: { enabled: false } })));
    expect(shown().settings).toEqual({ ...saved, speech: { enabled: false } });
  });

  it('puts a person\'s own change on top of what an admin saved meanwhile, and keeps two changes made at the same moment', async () => {
    let saved: Record<string, unknown> = { speech: { enabled: true }, mcp: { folderAccess: 'always' } };
    global.fetch = jest.fn(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      if (url === '/api/encryption/secure') return response({ initialized: true });
      if (url === '/api/env?includeSecrets=false') return response({ variables: {} });
      if (url.startsWith('/api/storage?')) return response({ value: saved });
      if (url === '/api/storage' && init?.method === 'POST') {
        const { base, value: sent } = JSON.parse(String(init.body));
        const value = mergeChanges(base, sent, saved);
        if (value.mcp.folderAccess !== (saved.mcp as { folderAccess: string }).folderAccess) {
          return response({ code: 'WORKSPACE_ADMIN_REQUIRED' }, false);
        }
        saved = value;
        return response({ value });
      }
      return response({ success: true });
    }) as typeof fetch;
    let save!: ReturnType<typeof useStorage>['updateSettings'];
    render(<StorageProvider><SaveProbe onReady={update => { save = update; }} /></StorageProvider>);
    const shown = () => JSON.parse(screen.getByTestId('save').textContent ?? '{}');
    await waitFor(() => expect(shown().settingsHydrated).toBe(true));

    saved = { ...saved, mcp: { folderAccess: 'off', lazyStart: true } };
    await act(async () => save((now) => ({ ...now, speech: { enabled: false } })));
    expect(saved).toEqual({ speech: { enabled: false }, mcp: { folderAccess: 'off', lazyStart: true } });
    expect(shown().settings).toEqual(saved);

    await act(async () => {
      await Promise.all([
        save((now) => ({ ...now, speech: { enabled: true } })),
        save((now) => ({ ...now, telemetry: { enabled: false } })),
      ]);
    });
    expect(saved).toMatchObject({ speech: { enabled: true }, telemetry: { enabled: false } });
    expect(shown().settings).toEqual(saved);
  });

  it('takes nothing back when a setting that could not be saved at first is saved after another one', async () => {
    let saved: Record<string, unknown> = { speech: { enabled: true } };
    let isReachable = false;
    global.fetch = jest.fn(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      if (url === '/api/encryption/secure') return response({ initialized: true });
      if (url === '/api/env?includeSecrets=false') return response({ variables: {} });
      if (url.startsWith('/api/storage?')) return response({ value: saved });
      if (url === '/api/storage' && init?.method === 'POST') {
        if (!isReachable) return response({}, false);
        saved = JSON.parse(String(init.body)).value;
        return response({ value: saved });
      }
      return response({ success: true });
    }) as typeof fetch;
    function Both() {
      const { settings, updateSettings } = useStorage();
      return (
        <>
          <SwitchRow
            name="late" label="Be counted" stored={settings.telemetry?.enabled === true}
            save={(enabled) => updateSettings((now) => ({ ...now, telemetry: { enabled } }))}
          />
          <SwitchRow
            name="other" label="Speech" stored={settings.speech.enabled}
            save={(enabled) => updateSettings((now) => ({ ...now, speech: { enabled } }))}
          />
        </>
      );
    }
    render(<StorageProvider><Both /></StorageProvider>);
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Speech' })).toBeChecked());
    jest.useFakeTimers();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Be counted' })); });
    expect(saved).toEqual({ speech: { enabled: true } });
    isReachable = true;
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Speech' })); });
    expect(saved).toEqual({ speech: { enabled: false } });
    await act(async () => { await jest.advanceTimersByTimeAsync(6_000); });
    expect(saved).toEqual({ speech: { enabled: false }, telemetry: { enabled: true } });
    jest.useRealTimers();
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

  it('clears settings and ignores late reads from the previous workspace when switching to a locked workspace', async () => {
    let finishLateEnv!: (value: Response) => void;
    let finishLateSettings!: (value: Response) => void;
    let holdOpenReads = false;
    global.fetch = jest.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      const ws = getSelectedWorkspace();
      if (url === '/api/init') return response({ success: true });
      if (ws === 'locked-ws') return { ok: false, status: 423, json: async () => ({ error: 'Locked' }) } as Response;
      if (url === '/api/env?includeSecrets=false') {
        if (holdOpenReads) return new Promise<Response>(resolve => { finishLateEnv = resolve; });
        return response({ variables: { OPEN_KEY: { value: 'abc', metadata: { isSecret: false }, revision: 'r1' } } });
      }
      if (url.startsWith('/api/storage?')) {
        if (holdOpenReads) return new Promise<Response>(resolve => { finishLateSettings = resolve; });
        return response({ value: { speech: { enabled: false } } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    setSelectedWorkspace('open-ws');
    render(
      <StorageProvider>
        <SettingsProbe />
      </StorageProvider>,
    );

    const readProbe = () => JSON.parse(screen.getByTestId('settings').textContent ?? '{}');
    await waitFor(() => {
      expect(readProbe()).toMatchObject({
        settingsHydrated: true,
        settings: { speech: { enabled: false } },
        globalEnvVars: { OPEN_KEY: expect.objectContaining({ value: 'abc' }) },
      });
    });

    holdOpenReads = true;
    await act(async () => {
      window.dispatchEvent(new Event('flujo:encryption-unlocked'));
    });
    await act(async () => {
      setSelectedWorkspace('locked-ws');
    });

    await waitFor(() => {
      expect(readProbe()).toEqual({
        settingsHydrated: false,
        settings: { speech: { enabled: true } },
        globalEnvVars: {},
      });
    });

    await act(async () => {
      finishLateEnv(response({ variables: { STALE_KEY: { value: 'stale', metadata: { isSecret: false }, revision: 'r2' } } }));
      finishLateSettings(response({ value: { speech: { enabled: false } } }));
    });
    expect(readProbe()).toEqual({
      settingsHydrated: false,
      settings: { speech: { enabled: true } },
      globalEnvVars: {},
    });
  });
});
