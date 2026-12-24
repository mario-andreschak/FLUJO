import { fireEvent, render, screen } from '@testing-library/react';
import ServerCard from '@/frontend/components/mcp/MCPServerManager/ServerCard';
import type { MCPServerConfig } from '@/shared/types/mcp';

jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
jest.mock('@/frontend/components/mcp/MCPServerManager/ServerLogo', () => () => null);
jest.mock('@/frontend/components/mcp/MCPServerManager/TransportBadge', () => () => null);

const card = { name: 'github-studio-pc', path: '', enabled: true, transport: 'streamable' as const };

it('is one button that the keyboard presses too', () => {
  const onClick = jest.fn();
  render(<ServerCard {...card} status="connected" selected onClick={onClick} />);
  const button = screen.getByRole('button', { name: /github-studio-pc/ });
  expect(button).toHaveAttribute('aria-pressed', 'true');
  fireEvent.keyDown(button, { key: 'Enter' });
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledTimes(2);
});

it('leaves the pressing to the list around it and does nothing while it is disabled', () => {
  const onClick = jest.fn();
  const { rerender } = render(<ServerCard {...card} status="connected" selectionManaged onClick={onClick} />);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  rerender(<ServerCard {...card} status="connected" disabled onClick={onClick} />);
  fireEvent.click(screen.getByRole('button'));
  expect(onClick).not.toHaveBeenCalled();
});

it('says that a resting app starts when used, and that one switched off is off', () => {
  const { rerender } = render(<ServerCard {...card} status="disconnected" onClick={jest.fn()} />);
  expect(screen.getByRole('img', { name: 'mcp.status.startsOnUse' })).toBeInTheDocument();
  rerender(<ServerCard {...card} status="disconnected" enabled={false} onClick={jest.fn()} />);
  expect(screen.getByRole('img', { name: 'mcp.status.disconnected' })).toBeInTheDocument();
});

it('keeps the saved key while its visible name follows a machine rename', () => {
  const config = (shownName: string) => ({
    ...card, shownName, disabled: false,
    serverUrl: 'http://127.0.0.1:4200/api/fleet/machines/m_abcdefghijklmnopqrstuvwxyz/mcp/github',
  } as unknown as MCPServerConfig);
  const { rerender } = render(<ServerCard {...card} status="connected" onClick={jest.fn()} serverConfig={config('github · Studio PC')} />);
  expect(screen.getByText('github · Studio PC')).toBeInTheDocument();
  rerender(<ServerCard {...card} status="connected" onClick={jest.fn()} serverConfig={config('github · Rechner im Arbeitszimmer')} />);
  const shownName = screen.getByText('github · Rechner im Arbeitszimmer');
  expect(shownName.closest('h3')).not.toHaveClass('MuiTypography-noWrap');
  expect(screen.queryByText('github-studio-pc')).not.toBeInTheDocument();
});
