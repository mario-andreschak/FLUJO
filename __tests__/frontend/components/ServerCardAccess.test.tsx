import { act, fireEvent, render, screen } from '@testing-library/react';
import ServerCard from '@/frontend/components/mcp/MCPServerManager/ServerCard';
import type { MCPServerConfig } from '@/shared/types/mcp';

jest.mock('@/frontend/services/mcp', () => ({ mcpService: { updateServerConfig: jest.fn() } }));
jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({
    t: (key: string, values?: { name?: string; names?: string }) => [key, values?.name ?? values?.names].filter(Boolean).join(' '),
    formatList: (values: string[]) => values.join(', '),
  }),
}));
jest.mock('@/frontend/utils/theme', () => ({ useThemeUtils: () => ({
  getThemeColor: (color: string) => color,
}) }));
jest.mock('@/frontend/utils/workspaceSelection', () => ({
  ...jest.requireActual('@/frontend/utils/workspaceSelection'),
  getSelectedWorkspace: () => 'default-workspace', withWorkspaceUrl: (url: string) => url,
}));
jest.mock('@/frontend/components/shared/CopyLinkButton', () => () => null);
jest.mock('@/frontend/components/shared/FolderAssignMenu', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/ServerLogo', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/TransportBadge', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/ServerUpdateDialog', () => () => null);

// A newcomer on the keyboard or with a screen reader must be able to open an app's tools,
// and every switch on the card must say what it turns on or off (#572).
describe('Connected Apps card for keyboard and screen-reader users', () => {
  it('opens the app through a real, named button and only once per press', () => {
    const onClick = jest.fn();
    render(<ServerCard name="filesystem" status="connected" path="" enabled transport="stdio" onClick={onClick} />);
    const open = screen.getByRole('button', { name: 'mcp.card.open filesystem' });
    expect(open.tagName).toBe('BUTTON');
    act(() => open.focus());
    expect(open).toHaveFocus();
    fireEvent.click(open);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('switch', { name: 'mcp.card.toggle filesystem' })).toBeChecked();
  });

  it('names the key an app waits for and leads to the place to enter it', () => {
    const onEdit = jest.fn();
    const config = { name: 'weather', transport: 'stdio', env: {}, requiredValues: ['WEATHER_KEY'] } as unknown as MCPServerConfig;
    render(<ServerCard name="weather" status="requires_authentication" path="" enabled transport="stdio" serverConfig={config} onClick={jest.fn()} onEdit={onEdit} />);
    expect(screen.getByText('mcp.card.needsKeyHelp WEATHER_KEY')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'mcp.card.enterKey' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('keeps signing in next to the key when the app offers both', () => {
    const config = { name: 'weather', transport: 'streamable', serverUrl: 'https://weather.example/mcp', env: {}, oauthScopes: ['read'],
      requiredValues: ['Authorization', 'X-Region'] } as unknown as MCPServerConfig;
    render(<ServerCard name="weather" status="requires_authentication" path="" enabled transport="streamable" serverConfig={config} onClick={jest.fn()} onEdit={jest.fn()} />);
    expect(screen.getByText('mcp.card.needsKeyHelp X-Region')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^mcp\.card\.authenticate/ })).toBeInTheDocument();
  });

  it.each([
    ['nothing saved', {}, true],
    ['turned off', { enableMcpApps: false, enableMcpSkills: false }, false],
    ['a separated app whose switches were never approved', { isolation: {} }, false],
  ])('shows what is really in effect for views and skills: %s', (_name, saved, on) => {
    const serverConfig = { name: 'filesystem', transport: 'stdio', disabled: false, ...saved } as unknown as MCPServerConfig;
    render(<ServerCard name="filesystem" status="connected" path="" enabled transport="stdio" onClick={jest.fn()} serverConfig={serverConfig} />);
    fireEvent.click(screen.getByRole('button', { name: /advanced/i }));
    for (const name of ['mcp.card.apps', 'mcp.card.skills']) {
      const shown = screen.getByRole('switch', { name });
      if (on) expect(shown).toBeChecked(); else expect(shown).not.toBeChecked();
    }
  });

  it('adds no inner button where the whole card is already the picker button', () => {
    render(<ServerCard name="filesystem" status="connected" path="" enabled transport="stdio" pickerMode onClick={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'mcp.card.open filesystem' })).not.toBeInTheDocument();
  });

  it('keeps the saved key while its visible name follows a machine rename', () => {
    const config = (shownName: string) => ({
      name: 'github-studio-pc',
      shownName,
      transport: 'streamable',
      serverUrl: 'http://127.0.0.1:4200/api/fleet/machines/m_abcdefghijklmnopqrstuvwxyz/mcp/github',
      disabled: false,
    } as unknown as MCPServerConfig);
    const props = {
      name: 'github-studio-pc',
      status: 'connected' as const,
      path: '',
      enabled: true,
      transport: 'streamable' as const,
      pickerMode: true,
      onClick: jest.fn(),
    };
    const { rerender } = render(<ServerCard {...props} serverConfig={config('github · Studio PC')} />);

    expect(screen.getByText('github · Studio PC')).toBeInTheDocument();
    rerender(<ServerCard {...props} serverConfig={config('github · Rechner im Arbeitszimmer')} />);
    const shownName = screen.getByText('github · Rechner im Arbeitszimmer');
    expect(shownName).toBeInTheDocument();
    expect(shownName.closest('h3')).not.toHaveClass('MuiTypography-noWrap');
    expect(screen.queryByText('github-studio-pc')).not.toBeInTheDocument();
  });
});

it.each(['connecting', 'initialization'] as const)('a card whose app is %s asks nothing itself: the page hears how all apps are doing', (status) => {
  jest.useFakeTimers();
  const onRetry = jest.fn();
  render(<ServerCard name="filesystem" status={status} path="" enabled transport="stdio" onClick={jest.fn()} onRetry={onRetry} />);
  act(() => jest.advanceTimersByTime(60_000));
  expect(onRetry).not.toHaveBeenCalled();
  jest.useRealTimers();
});
