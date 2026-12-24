/**
 * Navigation (issues #184, #1449): the setup-first primary navigation remains small and ordered, while
 * secondary destinations stay inside More. Nothing hides behind a switch.
 */
import { render, screen, fireEvent, within } from '@testing-library/react';

// --- Shared useStorage mock (configured per-test) -------------------------
const mockUpdateSettings = jest.fn();
let mockStorageValue: any = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
let mockPathname = '/';
const mockPush = jest.fn();
const originalMatchMedia = window.matchMedia;

function setCompactNavigation(compact: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: jest.fn().mockImplementation((query: string) => ({
      matches: query === COMPACT_NAVIGATION_QUERY ? compact : false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });
}

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => mockStorageValue,
}));

// Navigation-only external deps — irrelevant to the visibility assertions.
jest.mock('@/frontend/contexts/ThemeContext', () => ({
  useTheme: () => ({ toggleTheme: jest.fn(), isDarkMode: false }),
}));
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
  // #398: the navbar reads `?conversation=` to expose the open chat's magic link.
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/frontend/utils/navigationGuard', () => ({
  interceptNavigation: () => false,
}));
jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujo: () => ({
    open: false,
    openDock: jest.fn(),
    closeDock: jest.fn(),
    toggleDock: jest.fn(),
    getPageContext: jest.fn(),
    applyPageAction: jest.fn(),
    registerPage: jest.fn(() => jest.fn()),
  }),
  useAskFlujoPage: jest.fn(() => null),
}));

import Navigation, { COMPACT_NAVIGATION_QUERY } from '@/frontend/components/Navigation';
import { subscribeNewChatRequests } from '@/frontend/utils/quickActions';

describe('setup-first navigation (#184, #325, #1449)', () => {
  beforeEach(() => {
    mockUpdateSettings.mockClear();
    mockPush.mockClear();
    mockPathname = '/';
    setCompactNavigation(false);
  });

  afterAll(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('orders the primary navigation around the required setup journey', () => {
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<Navigation />);

    const primaryNavigation = screen.getByRole('navigation', { name: 'Primary navigation' });
    const primaryLinks = within(primaryNavigation).getAllByRole('link');

    expect(primaryLinks.map((link) => link.textContent?.trim())).toEqual([
      'AI Setup',
      'Connected Apps',
      'Agents',
      'Chats',
      'Fleet',
      'More',
    ]);
    expect(primaryLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/models',
      '/mcp',
      '/flows',
      '/chat',
      '/fleet',
      '/automation/triggers',
    ]);
    expect(within(primaryNavigation).getByRole('link', { name: 'Agents' })).toHaveAttribute('href', '/flows');
  });

  it('leads to the list of chats by a plain link and starts a new chat only by its own button', () => {
    mockPathname = '/chat';
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    const newChatRequested = jest.fn();
    const stopListening = subscribeNewChatRequests(newChatRequested);
    render(<Navigation />);

    const chats = screen.getByRole('link', { name: 'Chats' });
    expect(chats).toHaveAttribute('href', '/chat');
    expect(chats).toHaveAttribute('data-tour', 'nav-chat');
    expect(chats).toHaveAttribute('aria-current', 'page');
    fireEvent.click(chats);
    expect(newChatRequested).not.toHaveBeenCalled();

    const newChat = screen.getByRole('button', { name: 'New chat' });
    expect(newChat).not.toHaveAttribute('aria-current');
    fireEvent.click(newChat);
    expect(newChatRequested).toHaveBeenCalledTimes(1);
    stopListening();
  });

  it('starts a new chat from another page and from the drawer', () => {
    setCompactNavigation(true);
    mockPathname = '/flows';
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<Navigation />);

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    const drawer = screen.getByRole('dialog', { name: 'Primary navigation' });
    expect(within(drawer).getByRole('link', { name: 'Chats' })).toHaveAttribute('href', '/chat');
    fireEvent.click(within(drawer).getByRole('button', { name: 'New chat' }));
    expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(/^\/chat\?new=/));
  });

  it('shows every More destination without any switch, even before settings load', () => {
    mockPathname = '/automation/triggers';
    mockStorageValue = { settings: {}, settingsHydrated: false, updateSettings: mockUpdateSettings };
    render(<Navigation />);

    const moreSections = screen.getByRole('tablist', { name: 'More sections' });
    const tabs = within(moreSections).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Automations', 'Meetings', 'Experimental', 'Help', 'Settings']);
    expect(within(moreSections).getByRole('tab', { name: 'Settings' })).toHaveAttribute('href', '/settings');
  });

  it.each(['/automation/waves', '/waves'])(
    'selects Waves in More when %s is open',
    (pathname) => {
      mockPathname = pathname;
      mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
      render(<Navigation />);

      const moreSections = screen.getByRole('tablist', { name: 'More sections' });
      const experimental = within(moreSections).getByRole('tab', { name: 'Experimental · Waves' });
      expect(experimental).toHaveAttribute('aria-selected', 'true');
      expect(within(moreSections).getByRole('tab', { name: 'Automations' })).toHaveAttribute(
        'aria-selected',
        'false',
      );
    },
  );

  it('selects Personas in More when a Persona desk is open', () => {
    mockPathname = '/personas/jim';
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<Navigation />);

    const moreSections = screen.getByRole('tablist', { name: 'More sections' });
    expect(within(moreSections).getByRole('tab', { name: 'Experimental · Personas' })).toHaveAttribute('aria-selected', 'true');
  });

  it('selects Chain Chat in More when its experimental route is open', () => {
    mockPathname = '/chain-chat';
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<Navigation />);

    const moreSections = screen.getByRole('tablist', { name: 'More sections' });
    expect(within(moreSections).getByRole('tab', { name: 'Experimental · Chain Chat' })).toHaveAttribute('aria-selected', 'true');
    // A group wider than the window scrolls instead of hiding its first sections (#1320).
    expect(moreSections.closest('.MuiTabs-root')?.querySelector('.MuiTabs-scrollableX')).not.toBeNull();
  });

  it('lists Harness Lab, Personas and the other newer pages in one More menu', () => {
    mockPathname = '/automation/triggers';
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<Navigation />);

    const moreSections = screen.getByRole('tablist', { name: 'More sections' });
    const tabs = within(moreSections).getAllByRole('tab');
    // Newer sections share one menu (#1278).
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Automations', 'Meetings', 'Experimental', 'Help', 'Settings']);
    expect(within(moreSections).getByRole('tab', { name: 'Automations' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    fireEvent.click(within(moreSections).getByRole('tab', { name: 'Experimental' }));
    const menu = screen.getByRole('menu', { name: 'Experimental' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent?.trim())).toEqual(['Harness Lab', 'Personas', 'Roles', 'Packages', 'Activity', 'Chain Chat', 'Waves']);
    expect(items.map((item) => item.getAttribute('href'))).toEqual([
      '/harness', '/personas', '/roles', '/packages', '/statistics', '/chain-chat', '/automation/waves',
    ]);
  });

  it('leads to the Help page by a plain link', () => {
    mockPathname = '/docs/api';
    render(<Navigation />);
    const help = within(screen.getByRole('tablist', { name: 'More sections' })).getByRole('tab', { name: 'Help' });
    expect(help).toHaveAttribute('href', '/docs');
    expect(help).toHaveAttribute('aria-selected', 'true');
  });

  it('shows Waves, Personas, and Roles in the compact navigation drawer', () => {
    setCompactNavigation(true);
    mockPathname = '/automation/triggers';
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<Navigation />);

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    const drawer = screen.getByRole('button', { name: 'Close navigation menu' }).closest('.MuiDrawer-paper');
    expect(drawer).not.toBeNull();
    expect(within(drawer as HTMLElement).getByRole('link', { name: 'Waves' })).toHaveAttribute(
      'href',
      '/automation/waves',
    );
    expect(within(drawer as HTMLElement).getByRole('link', { name: 'Personas' })).toHaveAttribute(
      'href',
      '/personas',
    );
    expect(within(drawer as HTMLElement).getByRole('link', { name: 'Roles' })).toHaveAttribute(
      'href',
      '/roles',
    );
    expect(within(drawer as HTMLElement).getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/docs');
  });
});
