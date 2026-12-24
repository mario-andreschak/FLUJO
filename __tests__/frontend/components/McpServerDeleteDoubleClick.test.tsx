import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import ServerManager from '@/frontend/components/mcp/MCPServerManager';

const deleteServerMock = jest.fn();
const server = { name: 'search', transport: 'stdio', command: 'node', args: [], env: {}, disabled: false, status: 'connected' };

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
jest.mock('@/frontend/contexts/ThemeContext', () => ({ useTheme: () => ({}) }));
jest.mock('@/frontend/hooks/useServerStatus', () => ({ useServerStatus: () => ({
  servers: [server], connectingServers: new Set(), retryServer: jest.fn(), loadServers: jest.fn(),
  deleteServer: (...args: unknown[]) => deleteServerMock(...args),
}) }));
jest.mock('@/frontend/hooks/useUiPreference', () => ({ useWorkspaceUiPreference: (_key: string, initial: unknown) => React.useState(initial) }));
jest.mock('@/frontend/hooks/useAutoFocusSearch', () => ({ useAutoFocusSearch: () => React.useRef(null) }));
jest.mock('@/frontend/hooks/useScrollRestoration', () => ({ useScrollRestoration: () => ({ ref: React.useRef(null) }) }));
jest.mock('@/frontend/components/shared/PageHeader', () => ({ __esModule: true, default: ({ actions }: { actions: React.ReactNode }) => <div>{actions}</div> }));
jest.mock('@/frontend/components/mcp/MCPServerManager/ServerList', () => ({
  __esModule: true,
  default: ({ onServerDelete }: { onServerDelete: (name: string) => Promise<void> }) => (
    <button onClick={() => void onServerDelete('search')}>Delete search</button>
  ),
}));
jest.mock('@/frontend/components/mcp/MCPServerManager/Modals/ServerModal', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/ServerDetailsModal', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/McpAgentJourney', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/ComputerPermissions', () => () => null);
jest.mock('@/frontend/components/mcp/McpAppsDashboard', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/McpConnectionWizard', () => () => null);

it('deletes a server once and shows no error when Delete is clicked twice (#1509)', async () => {
  let finish!: () => void;
  deleteServerMock
    .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ status: 'deleted' }); }))
    .mockResolvedValue({ status: 'failed', error: 'Server "search" not found' });
  render(<ThemeProvider theme={createTheme()}><ServerManager /></ThemeProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
  const confirm = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete app' });
  fireEvent.click(confirm, { detail: 1 });
  fireEvent.click(confirm, { detail: 2 });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete app' }), { detail: 1 });
  await act(async () => finish());
  expect(deleteServerMock).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});
