import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import ServerManager from '@/frontend/components/mcp/MCPServerManager';

jest.mock('@/frontend/hooks/useServerTools', () => ({ useServerTools: () => ({ tools: [], error: 'not reachable', loadTools: jest.fn(), retryLoadTools: jest.fn() }) }));

const servers = [
  { name: 'github-studio-pc', shownName: 'github · Rechner im Arbeitszimmer', transport: 'streamable', serverUrl: 'http://localhost/github', env: {}, disabled: false, status: 'connected' },
  { name: 'search', transport: 'stdio', command: 'node', args: [], env: {}, disabled: false, status: 'connected' },
];

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
jest.mock('@/frontend/contexts/ThemeContext', () => {
  const theme = () => ({ isDarkMode: false });
  return { useTheme: theme, useOptionalTheme: theme };
});
jest.mock('@/frontend/hooks/useServerStatus', () => ({ useServerStatus: () => ({
  servers, connectingServers: new Set(), retryServer: jest.fn(), loadServers: jest.fn(), deleteServer: jest.fn(),
}) }));
jest.mock('@/frontend/hooks/useUiPreference', () => ({ useWorkspaceUiPreference: (_key: string, initial: unknown) => React.useState(initial) }));
jest.mock('@/frontend/hooks/useAutoFocusSearch', () => ({ useAutoFocusSearch: () => React.useRef(null) }));
jest.mock('@/frontend/hooks/useScrollRestoration', () => ({ useScrollRestoration: () => ({ ref: React.useRef(null) }) }));
jest.mock('@/frontend/components/mcp/MCPServerManager/ServerList', () => ({
  __esModule: true,
  default: ({ servers: listed, onServerSelect, onServerDelete }: {
    servers: typeof servers; onServerSelect: (name: string) => void; onServerDelete: (name: string) => void;
  }) => listed.map((server) => (
    <div key={server.name} data-testid="listed-app">
      {server.name}
      <button onClick={() => onServerSelect(server.name)}>Open {server.name}</button>
      <button onClick={() => onServerDelete(server.name)}>Delete {server.name}</button>
    </div>
  )),
}));
jest.mock('@/frontend/components/mcp/MCPServerManager/Modals/ServerModal', () => () => null);
jest.mock('@/frontend/components/mcp/MCPToolManager/ToolTester', () => () => null);
jest.mock('@/frontend/components/AskFlujo/AskFlujoButton', () => () => null);
jest.mock('@/frontend/components/BugReport/BugReportButton', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/McpAgentJourney', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/ComputerPermissions', () => () => null);
jest.mock('@/frontend/components/mcp/McpAppsDashboard', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/McpConnectionWizard', () => () => null);

describe('an app of another machine has one name on the Apps page', () => {
  beforeEach(() => { render(<ThemeProvider theme={createTheme()}><ServerManager /></ThemeProvider>); });

  it('in its own window', async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Open github-studio-pc' }));
    const appWindow = await screen.findByRole('dialog');
    expect(within(appWindow).getByText('Tool Manager — github · Rechner im Arbeitszimmer')).toBeInTheDocument();
    expect(appWindow).not.toHaveTextContent('github-studio-pc');
  });

  it('in the question before it is deleted', async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Delete github-studio-pc' }));
    expect(within(await screen.findByRole('dialog')).getByText('Delete “github · Rechner im Arbeitszimmer”?')).toBeInTheDocument();
  });

  it('and is found by it', () => {
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'arbeitszimmer' } });
    expect(screen.getAllByTestId('listed-app')).toHaveLength(1);
    expect(screen.getByTestId('listed-app')).toHaveTextContent('github-studio-pc');
  });
});
