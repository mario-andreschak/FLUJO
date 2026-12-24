/**
 * Navigation and the Settings > Advanced page (issues #184, #1449).
 *
 *  - The setup-first primary navigation remains small and ordered, while
 *    secondary destinations stay inside More. Nothing hides behind a switch.
 *  - The Advanced page keeps only real choices and saves them merged.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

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
import RunningAndLimitsSettings from '@/frontend/components/Settings/RunningAndLimitsSettings';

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
      'AI models',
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
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Automations', 'Meetings', 'Usage', 'Improve agents', 'Packages', 'Experimental', 'Help', 'Settings']);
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

  it('lists Personas and the other newer pages in one More menu', () => {
    mockPathname = '/automation/triggers';
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<Navigation />);

    const moreSections = screen.getByRole('tablist', { name: 'More sections' });
    const tabs = within(moreSections).getAllByRole('tab');
    // Newer sections share one menu (#1278).
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Automations', 'Meetings', 'Usage', 'Improve agents', 'Packages', 'Experimental', 'Help', 'Settings']);
    expect(within(moreSections).getByRole('tab', { name: 'Automations' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    fireEvent.click(within(moreSections).getByRole('tab', { name: 'Experimental' }));
    const menu = screen.getByRole('menu', { name: 'Experimental' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent?.trim())).toEqual(['Personas', 'Roles', 'Chain Chat', 'Waves']);
    expect(items.map((item) => item.getAttribute('href'))).toEqual([
      '/personas', '/roles', '/chain-chat', '/automation/waves',
    ]);
  });

  it('offers API reference, tutorials and per-page help from the Help menu', () => {
    mockPathname = '/settings';
    mockStorageValue = { settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<Navigation />);
    fireEvent.click(within(screen.getByRole('tablist', { name: 'More sections' })).getByRole('tab', { name: 'Help' }));
    const menu = screen.getByRole('menu', { name: 'Help' });
    expect(within(menu).getByRole('menuitem', { name: 'API reference' })).toHaveAttribute('href', '/docs');
    expect(within(menu).getByRole('menuitem', { name: 'Tutorials' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Connected Apps' })).toHaveAttribute(
      'href', 'https://github.com/mario-andreschak/FLUJO/blob/main/docs/features/mcp',
    );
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
    // The drawer has no Help menu: it names the developer page and offers the tutorials first (#1510).
    const tutorials = within(drawer as HTMLElement).getByRole('button', { name: 'Tutorials' });
    const apiReference = within(drawer as HTMLElement).getByRole('link', { name: 'API reference' });
    expect(apiReference).toHaveAttribute('href', '/docs');
    expect(tutorials.compareDocumentPosition(apiReference) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(drawer as HTMLElement).queryByRole('link', { name: 'Help' })).not.toBeInTheDocument();
  });
});

describe('Settings > Running and limits (#184, #1449)', () => {
  beforeEach(() => {
    mockUpdateSettings.mockClear();
  });

  it('keeps only real choices, in task-oriented order', () => {
    mockStorageValue = { settings: { speech: { enabled: true } }, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<RunningAndLimitsSettings />);

    const headings = ['After a restart', 'Context management', 'MCP and apps', 'Snapshots and recovery']
      .map((name) => screen.getByRole('heading', { name }));
    headings.slice(1).forEach((heading, index) => {
      expect(headings[index].compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING)
        .toBeTruthy();
    });
    expect(screen.getAllByRole('switch').map((toggle) => toggle.getAttribute('name')).filter(Boolean).sort())
      .toEqual(['goOnAfterRestart', 'requireAppLaunchClick']);
    expect(screen.queryByRole('switch', { name: /Experimental Features/i })).not.toBeInTheDocument();
  });

  it('lets work go on after a restart until the person says otherwise', () => {
    const settings = { speech: { enabled: true } };
    mockStorageValue = { settings, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<RunningAndLimitsSettings />);

    const goesOn = screen.getByRole('switch', { name: 'Go on with work after a restart' });
    expect(goesOn).toBeChecked();
    fireEvent.click(goesOn);
    expect(mockUpdateSettings).toHaveBeenCalledWith({ ...settings, goOnAfterRestart: false });
  });

  it('defaults MCP App click gating to off and leaves folder access to its own section', () => {
    mockStorageValue = {
      settings: { speech: { enabled: true } },
      settingsHydrated: true,
      updateSettings: mockUpdateSettings,
    };
    render(<RunningAndLimitsSettings />);

    expect(screen.getByRole('switch', {
      name: /Ask before a view of an app opens/i,
    })).not.toBeChecked();
    expect(screen.queryByText(/folder access/i)).not.toBeInTheDocument();
    expect(screen.queryByText('MCP App consent')).not.toBeInTheDocument();
  });

  it('shows and updates remembered MCP App consent when click gating is enabled', async () => {
    mockStorageValue = {
      settings: {
        speech: { enabled: true },
        mcp: { requireAppLaunchClick: true },
      },
      settingsHydrated: true,
      updateSettings: mockUpdateSettings,
    };
    const originalFetch = global.fetch;
    const fetchSpy = jest.fn(async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const url = String(input);
      if (url === '/api/snapshots') {
        return { ok: false } as Response;
      }
      if (url === '/api/mcp/app-consent?manage=true') {
        return {
          ok: true,
          json: async () => ({
            entries: [{
              serverName: 'acme',
              uri: 'ui://acme/dashboard',
              decision: 'deny-always',
              updatedAt: 1,
            }],
          }),
        } as Response;
      }
      if (url === '/api/mcp/app-consent' && init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({ status: 'granted' }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    global.fetch = fetchSpy as typeof fetch;

    try {
      render(<RunningAndLimitsSettings />);

      expect(await screen.findByText('MCP App consent')).toBeInTheDocument();
      expect(await screen.findByText('ui://acme/dashboard')).toBeInTheDocument();
      expect(screen.getByText('Blocked')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
      await waitFor(() => expect(fetchSpy).toHaveBeenLastCalledWith(
        '/api/mcp/app-consent',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            serverName: 'acme',
            uri: 'ui://acme/dashboard',
            decision: 'allow-always',
          }),
        }),
      ));
      expect(await screen.findByText('Allowed')).toBeInTheDocument();
    } finally {
      if (originalFetch) global.fetch = originalFetch;
      else delete (global as { fetch?: typeof fetch }).fetch;
    }
  });

  it('shows values saved by hand and hands each back to FLUJO, but offers none to set', () => {
    mockStorageValue = {
      settings: { speech: { enabled: true }, context: { compactionThresholdPercent: 60, toolDescriptionMaxChars: 1200 } },
      settingsHydrated: true,
      updateSettings: mockUpdateSettings,
    };
    const { rerender } = render(<RunningAndLimitsSettings />);

    expect(screen.getByText('Descriptions of tools are cut after 1,200 characters.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Let FLUJO decide: Older messages are summarized once a chat fills 60 %/ }));
    expect(mockUpdateSettings).toHaveBeenLastCalledWith({
      speech: { enabled: true },
      context: { compactionThresholdPercent: undefined, toolDescriptionMaxChars: 1200 },
    });

    mockStorageValue = { settings: { speech: { enabled: true } }, settingsHydrated: true, updateSettings: mockUpdateSettings };
    rerender(<RunningAndLimitsSettings key="empty" />);
    expect(screen.queryByRole('button', { name: /Let FLUJO decide/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/set by hand/)).not.toBeInTheDocument();
  });

  it.each([0, 1, 2])('shows a saved %i for the newest messages as the two it means, and removes it', (historyKeepRecentMessages) => {
    mockStorageValue = { settings: { context: { historyKeepRecentMessages } }, settingsHydrated: true, updateSettings: mockUpdateSettings };
    render(<RunningAndLimitsSettings />);
    fireEvent.click(screen.getByRole('button', { name: /Let FLUJO decide: Only the newest 2 messages/ }));
    expect(mockUpdateSettings).toHaveBeenLastCalledWith({ context: { historyKeepRecentMessages: undefined } });
  });

  it('persists the MCP App click choice without dropping other settings', () => {
    mockStorageValue = {
      settings: {
        speech: { enabled: true },
        mcp: { lazyStart: true },
      },
      settingsHydrated: true,
      updateSettings: mockUpdateSettings,
    };
    render(<RunningAndLimitsSettings />);

    fireEvent.click(screen.getByRole('switch', {
      name: /Ask before a view of an app opens/i,
    }));
    expect(mockUpdateSettings).toHaveBeenLastCalledWith({
      speech: { enabled: true },
      mcp: { lazyStart: true, requireAppLaunchClick: true },
    });

  });
});
