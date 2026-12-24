import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mockTryLoadModels = jest.fn();
const mockLoadFlows = jest.fn();
const mockCountConversations = jest.fn();
const mockStartTour = jest.fn();
const mockUpdateSettings = jest.fn();
let mockSettings: {
  update: { checkOnStartup: boolean };
  onboarding?: { completed: boolean; dashboardCardsHidden?: boolean; dashboardDismissedCards?: string[] };
};

jest.mock('@/frontend/services/model', () => ({
  modelService: { tryLoadModels: (...args: unknown[]) => mockTryLoadModels(...args) },
}));

jest.mock('@/frontend/services/flow', () => ({
  flowService: { loadFlows: (...args: unknown[]) => mockLoadFlows(...args) },
}));

jest.mock('@/frontend/services/chat', () => ({
  chatService: { countConversations: (...args: unknown[]) => mockCountConversations(...args) },
}));

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: mockSettings, updateSettings: mockUpdateSettings }),
}));

jest.mock('@/frontend/contexts/TourContext', () => ({
  useTour: () => ({
    startTour: mockStartTour,
    canStartTour: true,
    saveDashboardDismissals: (cards: string[]) => mockUpdateSettings({
      ...mockSettings,
      onboarding: { ...mockSettings.onboarding, completed: mockSettings.onboarding?.completed ?? false,
        dashboardCardsHidden: false, dashboardDismissedCards: cards },
    }),
  }),
}));

jest.mock('@/frontend/components/FeedbackBanner', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import HomePage from '@/app/page';

const okJson = (body: object) => ({
  ok: true,
  json: async () => body,
});

const dismissLabels = {
  ai: 'Dismiss Connect your AI card',
  assistant: 'Dismiss Create an agent card',
  talk: 'Dismiss Talk to your agent card',
  connectedApps: 'Dismiss connected apps notice',
};

const lastDismissedCards = () => {
  const call = mockUpdateSettings.mock.calls.at(-1)?.[0];
  return call?.onboarding?.dashboardDismissedCards as string[] | undefined;
};

describe('setup-first home journey', () => {
  beforeEach(() => {
    mockTryLoadModels.mockReset();
    mockLoadFlows.mockReset();
    mockCountConversations.mockReset();
    mockCountConversations.mockResolvedValue(0);
    mockStartTour.mockReset();
    mockUpdateSettings.mockReset();
    mockUpdateSettings.mockResolvedValue(undefined);
    mockSettings = {
      update: { checkOnStartup: false },
      onboarding: { completed: true },
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (payload.action === 'status') return okJson({ initialized: true, locked: false, protection: 'passphrase' }) as Response;
        return okJson({}) as Response;
      }),
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    Reflect.deleteProperty(globalThis, 'fetch');
  });

  const renderDashboard = async () => {
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([{ id: 'assistant-1' }]);

    const result = render(<HomePage />);
    await waitFor(() => expect(screen.getByRole('button', { name: dismissLabels.ai })).toBeInTheDocument());
    return result;
  };

  it('requires AI setup before agent creation or chat', async () => {
    mockTryLoadModels.mockResolvedValue([]);
    mockLoadFlows.mockResolvedValue([]);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('Required')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Connect AI' })).toHaveAttribute('href', '/models?add=1');
    expect(screen.getByRole('button', { name: 'Connect AI first' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Finish AI setup first' })).toBeDisabled();
    expect(screen.queryByRole('heading', { name: /What would you like AI to help with/i })).not.toBeInTheDocument();
  });

  it('unlocks the simple builder with saved AI settings while pointing to model testing and keeping Talk gated', async () => {
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([]);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Test model' })).toHaveAttribute('href', '/models');
    expect(screen.getByRole('link', { name: 'Open simple builder' })).toHaveAttribute(
      'href',
      '/flows?create=assistant',
    );
    expect(screen.getByRole('button', { name: 'Create an agent first' })).toBeDisabled();
  });

  it.each([
    { state: 'missing', models: [], aiAction: 'Connect AI', aiHref: '/models?add=1' },
    { state: 'unavailable', models: null, aiAction: 'Open AI models', aiHref: '/models' },
  ])('explains $state AI settings before agent creation when the bundled agent already exists', async ({ models, aiAction, aiHref }) => {
    mockTryLoadModels.mockResolvedValue(models);
    mockLoadFlows.mockResolvedValue([{ id: 'default-agent-flujo', name: 'FLUJO' }]);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('FLUJO agent included')).toBeInTheDocument());
    expect(screen.queryByText('1 created')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: aiAction })).toHaveAttribute('href', aiHref);
    expect(screen.getByRole('button', { name: 'Connect AI first' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Finish AI setup first' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Create another' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create another' })).not.toBeInTheDocument();
  });

  it('on a fresh install with a saved AI, lets the person talk to the built-in agent without claiming they made one', async () => {
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([{ id: 'default-agent-flujo', name: 'FLUJO' }]);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('FLUJO agent included')).toBeInTheDocument());
    expect(screen.queryByText('1 created')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open simple builder' })).toHaveAttribute('href', '/flows?create=assistant');
    expect(screen.queryByRole('link', { name: 'Create another' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start talking' })).toHaveAttribute('href', '/chat');
  });

  it('counts only the agents the person made', async () => {
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([{ id: 'default-agent-flujo', name: 'FLUJO' }, { id: 'assistant-1' }]);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('1 created')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Create another' })).toHaveAttribute('href', '/flows?create=assistant');
  });

  it('unlocks Talk after both a model and an agent exist', async () => {
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([{ id: 'assistant-1' }]);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('1 created')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Create another' })).toHaveAttribute(
      'href',
      '/flows?create=assistant',
    );
    expect(screen.getByRole('link', { name: 'Start talking' })).toHaveAttribute('href', '/chat');
    expect(screen.getByText('Not started')).toBeInTheDocument();
  });

  it('does not claim successful use or run a model test when only saved setup and a chat record exist', async () => {
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([{ id: 'default-agent-flujo', name: 'FLUJO' }]);
    mockCountConversations.mockResolvedValue(1);
    render(<HomePage />);

    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(screen.getByText('FLUJO agent included')).toBeInTheDocument();
    expect(screen.getByText('Started')).toBeInTheDocument();
    expect(screen.queryByText(/^(Connected|Ready|Completed)$/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Test model' })).toHaveAttribute('href', '/models');
    const requests = (globalThis.fetch as jest.Mock).mock.calls.map(([input]: [RequestInfo | URL]) => String(input));
    expect(requests).not.toContain('/api/model/test');
    expect(requests).not.toContain('/api/avatar/work-model');
  });

  it('stops asking for the setup once all three steps are done, and never shows the steps first', async () => {
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([{ id: 'assistant-1' }]);
    let countKnown = (_count: number) => {};
    mockCountConversations.mockReturnValue(new Promise<number>((resolve) => { countKnown = resolve; }));

    render(<HomePage />);
    await waitFor(() => expect(mockCountConversations).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole('region', { name: 'Getting started' })).not.toBeInTheDocument();
    expect(screen.queryByText('Set up once. Then just use it.')).not.toBeInTheDocument();

    await act(async () => { countKnown(3); });
    expect(screen.getByText('What do you want to do?')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Getting started' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Follow these three steps/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start talking' })).toHaveAttribute('href', '/chat');
  });

  it('no longer offers the collective hide/show toggle', async () => {
    await renderDashboard();

    expect(screen.queryByRole('button', { name: 'Hide completed setup steps' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show setup steps' })).not.toBeInTheDocument();
  });

  it('exposes an accessible dismiss control on every dashboard card', async () => {
    await renderDashboard();

    for (const label of Object.values(dismissLabels)) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
  });

  it('dismisses only the selected setup card and preserves unrelated settings', async () => {
    await renderDashboard();

    fireEvent.click(screen.getByRole('button', { name: dismissLabels.assistant }));

    expect(screen.queryByRole('button', { name: dismissLabels.assistant })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: dismissLabels.ai })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: dismissLabels.talk })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: dismissLabels.connectedApps })).toBeInTheDocument();
    expect(screen.queryByText('Create an agent')).not.toBeInTheDocument();

    expect(mockUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({
      update: { checkOnStartup: false },
      onboarding: expect.objectContaining({
        completed: true,
        dashboardDismissedCards: ['assistant'],
      }),
    }));
  });

  it('dismisses the connected apps card without touching the setup cards', async () => {
    await renderDashboard();

    fireEvent.click(screen.getByRole('button', { name: dismissLabels.connectedApps }));

    expect(screen.queryByText('Connected Apps are optional')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Getting started' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: dismissLabels.ai })).toBeInTheDocument();
    expect(lastDismissedCards()).toEqual(['connectedApps']);
  });

  it('keeps earlier dismissals when several cards are dismissed in sequence', async () => {
    await renderDashboard();

    fireEvent.click(screen.getByRole('button', { name: dismissLabels.ai }));
    expect(lastDismissedCards()).toEqual(['ai']);

    fireEvent.click(screen.getByRole('button', { name: dismissLabels.talk }));
    expect(lastDismissedCards()).toEqual(['ai', 'talk']);

    fireEvent.click(screen.getByRole('button', { name: dismissLabels.connectedApps }));
    expect(lastDismissedCards()).toEqual(['ai', 'talk', 'connectedApps']);
  });

  it('keeps persisted dismissals hidden after a reload', async () => {
    mockSettings = {
      update: { checkOnStartup: false },
      onboarding: { completed: true, dashboardDismissedCards: ['talk', 'connectedApps'] },
    };

    await renderDashboard();

    expect(screen.getByRole('button', { name: dismissLabels.ai })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: dismissLabels.talk })).not.toBeInTheDocument();
    expect(screen.queryByText('Connected Apps are optional')).not.toBeInTheDocument();
  });

  it('lets the person close the optional password hint, and it stays closed (#1510)', async () => {
    window.localStorage.clear();
    (globalThis.fetch as jest.Mock).mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      if (payload.action === 'status') return okJson({ initialized: true, locked: false, protection: 'machine' }) as Response;
      return okJson({}) as Response;
    });
    const first = await renderDashboard();
    const hint = await screen.findByText(/Protect stored credentials/);
    fireEvent.click(within(hint.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/Protect stored credentials/)).not.toBeInTheDocument();
    first.unmount();
    await renderDashboard();
    expect(screen.queryByText(/Protect stored credentials/)).not.toBeInTheDocument();
    window.localStorage.clear();
  });

  it('renders no empty setup grid once every setup card is dismissed', async () => {
    mockSettings = {
      update: { checkOnStartup: false },
      onboarding: { completed: true, dashboardDismissedCards: ['ai', 'assistant', 'talk'] },
    };
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([{ id: 'assistant-1' }]);
    mockCountConversations.mockResolvedValue(1);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('Connected Apps are optional')).toBeInTheDocument());
    expect(screen.queryByRole('region', { name: 'Getting started' })).not.toBeInTheDocument();
  });

  it('honors the legacy collective hidden flag without hiding connected apps', async () => {
    mockSettings = {
      update: { checkOnStartup: false },
      onboarding: { completed: true, dashboardCardsHidden: true },
    };
    mockTryLoadModels.mockResolvedValue([{ id: 'model-1' }]);
    mockLoadFlows.mockResolvedValue([{ id: 'assistant-1' }]);
    mockCountConversations.mockResolvedValue(1);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('Connected Apps are optional')).toBeInTheDocument());
    expect(screen.queryByRole('region', { name: 'Getting started' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: dismissLabels.connectedApps }));

    expect(mockUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({
      onboarding: expect.objectContaining({
        completed: true,
        dashboardCardsHidden: false,
        dashboardDismissedCards: ['ai', 'assistant', 'talk', 'connectedApps'],
      }),
    }));
  });

  it('allows dismissing an incomplete setup card without triggering its action', async () => {
    mockTryLoadModels.mockResolvedValue([]);
    mockLoadFlows.mockResolvedValue([]);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('Required')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: dismissLabels.ai }));

    expect(screen.queryByRole('link', { name: 'Connect AI' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: dismissLabels.assistant })).toBeInTheDocument();
    expect(lastDismissedCards()).toEqual(['ai']);
  });

  it('does not mislabel a failed model check as missing setup', async () => {
    mockTryLoadModels.mockResolvedValue(null);
    mockLoadFlows.mockResolvedValue([]);

    render(<HomePage />);

    await waitFor(() => expect(screen.getByText('Open to check')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Open AI models' })).toHaveAttribute('href', '/models');
    expect(screen.queryByText('Required')).not.toBeInTheDocument();
  });
});
