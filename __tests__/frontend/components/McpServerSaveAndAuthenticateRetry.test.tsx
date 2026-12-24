import React from 'react';
import { act, render } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import ServerManager from '@/frontend/components/mcp/MCPServerManager';
import type { SaveAndAuthenticateResult } from '@/frontend/components/mcp/MCPServerManager/Modals/ServerModal/types';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';

const addServerMock = jest.fn();
const updateServerMock = jest.fn();
let modalProps: {
  onSaveAndAuthenticate: (config: MCPServerConfig) => Promise<SaveAndAuthenticateResult>;
  onClose: () => void;
};

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
jest.mock('@/frontend/contexts/ThemeContext', () => ({ useTheme: () => ({}) }));
jest.mock('@/frontend/hooks/useServerStatus', () => ({ useServerStatus: () => ({
  servers: [], connectingServers: new Set(), retryServer: jest.fn(), loadServers: jest.fn(),
  addServer: (...args: unknown[]) => addServerMock(...args),
  updateServer: (...args: unknown[]) => updateServerMock(...args),
}) }));
jest.mock('@/frontend/hooks/useUiPreference', () => ({ useWorkspaceUiPreference: (_key: string, initial: unknown) => React.useState(initial) }));
jest.mock('@/frontend/hooks/useAutoFocusSearch', () => ({ useAutoFocusSearch: () => React.useRef(null) }));
jest.mock('@/frontend/utils/oauth', () => ({ reserveOAuthPopup: () => ({ close: jest.fn() }), openOAuthPopup: jest.fn() }));
jest.mock('@/frontend/hooks/useScrollRestoration', () => ({ useScrollRestoration: () => ({ ref: React.useRef(null) }) }));
jest.mock('@/frontend/components/shared/PageHeader', () => ({ __esModule: true, default: ({ actions }: { actions: React.ReactNode }) => <div>{actions}</div> }));
jest.mock('@/frontend/components/mcp/MCPServerManager/ServerList', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/Modals/ServerModal', () => (props: typeof modalProps) => {
  modalProps = props;
  return null;
});
jest.mock('@/frontend/components/mcp/MCPServerManager/ServerDetailsModal', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/McpAgentJourney', () => () => null);
jest.mock('@/frontend/components/mcp/McpAppsDashboard', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/McpConnectionWizard', () => () => null);

const remote = { name: 'notes', transport: 'streamable', serverUrl: 'https://notes.example/mcp', env: {}, disabled: false } as unknown as MCPServerConfig;

describe('Save & Authenticate from the add dialog (#1551)', () => {
  const previousFetch = global.fetch;
  beforeEach(() => {
    jest.clearAllMocks();
    addServerMock.mockResolvedValue({ ok: true, savedAs: 'notes-2' });
    updateServerMock.mockResolvedValue({ ok: true, savedAs: 'notes-2' });
    global.fetch = jest.fn(async () => ({
      ok: false,
      json: async () => ({ needsClientCredentials: true, error: 'Enter a client ID' }),
    })) as unknown as typeof fetch;
  });
  afterAll(() => { global.fetch = previousFetch; });

  it('updates the app it already saved, under the name it was saved with, when the user tries again', async () => {
    render(<ThemeProvider theme={createTheme()}><ServerManager /></ThemeProvider>);

    await act(async () => {
      expect(await modalProps.onSaveAndAuthenticate(remote)).toEqual({ status: 'needs_client_credentials', error: 'Enter a client ID' });
    });
    const withClient = { ...remote, oauth: { clientId: 'abc' } } as unknown as MCPServerConfig;
    await act(async () => { await modalProps.onSaveAndAuthenticate(withClient); });

    expect(addServerMock).toHaveBeenCalledTimes(1);
    expect(updateServerMock).toHaveBeenCalledWith(withClient, 'notes-2');
  });

  it('adds again after the dialog was closed', async () => {
    render(<ThemeProvider theme={createTheme()}><ServerManager /></ThemeProvider>);

    await act(async () => { await modalProps.onSaveAndAuthenticate(remote); });
    act(() => modalProps.onClose());
    await act(async () => { await modalProps.onSaveAndAuthenticate({ ...remote, name: 'notes-2' } as MCPServerConfig); });

    expect(addServerMock).toHaveBeenCalledTimes(2);
    expect(updateServerMock).not.toHaveBeenCalled();
  });
});
