import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WORKSPACE_STORAGE_KEY } from '@/frontend/utils/workspaceSelection';
import type { Model } from '@/shared/types';

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  refresh: jest.fn(),
};
const mockLoadModels = jest.fn();
const mockCreateModelAgent = jest.fn();
const mockUpdateModel = jest.fn();
const mockAddModel = jest.fn();
const mockGuidedResult = jest.fn();
const mockNavigateWorkspaceRoute = jest.fn();
const mockT = (key: string) => key;
let mockGuidedCandidate: Model;

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('uuid', () => ({
  v4: () => 'creation-id',
}));

jest.mock('@/frontend/services/model', () => ({
  getModelService: () => ({
    loadModels: (...args: unknown[]) => mockLoadModels(...args),
    updateModel: (...args: unknown[]) => mockUpdateModel(...args),
    addModel: (...args: unknown[]) => mockAddModel(...args),
  }),
}));

const mockSynthesizeQuickChat = jest.fn();
const mockCreateConversation = jest.fn();

jest.mock('@/frontend/services/flow', () => ({
  flowService: {
    createModelAgent: (...args: unknown[]) => mockCreateModelAgent(...args),
  },
}));

jest.mock('@/frontend/services/chat', () => ({
  chatService: {
    synthesizeQuickChat: (...args: unknown[]) => mockSynthesizeQuickChat(...args),
    createConversation: (...args: unknown[]) => mockCreateConversation(...args),
  },
}));

jest.mock('@/frontend/components/models/list/ModelList', () => ({
  __esModule: true,
  default: ({
    onQuickChat,
    onConvertToAgent,
  }: {
    onQuickChat?: (modelId: string) => void;
    onConvertToAgent?: (modelId: string) => void;
  }) => (
    <>
      <button type="button" onClick={() => onQuickChat?.('model-1')}>
        Quick chat model
      </button>
      <button type="button" onClick={() => onConvertToAgent?.('model-1')}>
        Convert model
      </button>
    </>
  ),
}));

jest.mock('@/frontend/components/Chat/QuickChatDialog', () => ({
  __esModule: true,
  default: ({
    initialModelId,
    lockModelSelection,
    onStart,
  }: {
    initialModelId?: string;
    lockModelSelection?: boolean;
    onStart: (selection: {
      modelId: string;
      flowName: string;
      servers: Array<{ name: string; enabledTools?: string[] }>;
      systemPrompt?: string;
    }) => Promise<void>;
  }) => (
    <div data-testid="conversion-dialog">
      <span>{initialModelId}</span>
      <span>{String(lockModelSelection)}</span>
      <button
        type="button"
        onClick={() => {
          void onStart({
            modelId: initialModelId ?? '',
            flowName: 'Converted agent',
            servers: [{ name: 'connected-app', enabledTools: ['lookup'] }],
            systemPrompt: 'Be useful.',
          });
        }}
      >
        Save converted agent
      </button>
    </div>
  ),
}));

jest.mock('@/frontend/components/models/modal', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/frontend/components/models/ModelConnectionWizard', () => ({
  __esModule: true,
  default: ({ onCreateModels }: { onCreateModels: (models: unknown[]) => Promise<unknown> }) => (
    <button onClick={() => void onCreateModels([mockGuidedCandidate]).then(mockGuidedResult)}>Save guided credentials</button>
  ),
}));

jest.mock('@/frontend/components/shared/StickySearchBar', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('@/frontend/components/shared/Spinner', () => ({
  __esModule: true,
  default: () => <div>Loading models</div>,
}));

jest.mock('@/frontend/hooks/useAutoFocusSearch', () => ({
  useAutoFocusSearch: () => ({ current: null }),
}));

jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({ t: mockT }),
}));

jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujoPage: jest.fn(),
}));

jest.mock('@/frontend/utils/workspaceNavigation', () => ({
  navigateWorkspaceRoute: (...args: unknown[]) => mockNavigateWorkspaceRoute(...args),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import ModelClient from '@/app/models/ModelClient';

describe('model-to-agent conversion navigation', () => {
  beforeEach(() => {
    mockRouter.push.mockReset();
    mockRouter.replace.mockReset();
    mockRouter.back.mockReset();
    mockNavigateWorkspaceRoute.mockReset();
    mockCreateModelAgent.mockReset().mockResolvedValue({
      flowId: 'created-flow',
      name: 'Converted agent',
    });
    mockUpdateModel.mockReset().mockImplementation(async model => ({ success: true, model: { ...model, ApiKey: 'masked' } }));
    mockAddModel.mockReset();
    mockGuidedResult.mockReset();
    mockGuidedCandidate = {
      id: 'new-draft-id', name: 'source-model', displayName: 'Wizard name',
      provider: 'openai', ApiKey: 'corrected-key', baseUrl: '', promptTemplate: '',
    };
    mockLoadModels.mockReset().mockResolvedValue([{
      id: 'model-1',
      name: 'source-model',
      displayName: 'Source Model',
      description: '',
      ApiKey: 'must-not-leave-model-state',
      baseUrl: '',
      provider: 'openai',
      promptTemplate: '',
      temperature: '0',
    }]);
    window.localStorage.clear();
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'game-dev');
    window.history.replaceState({}, '', '/models?workspace=game-dev');
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('opens the converted flow through the workspace-aware advanced editor contract', async () => {
    render(<ModelClient />);

    fireEvent.click(await screen.findByRole('button', { name: 'Convert model' }));
    expect(await screen.findByTestId('conversion-dialog')).toHaveTextContent('model-1true');

    fireEvent.click(screen.getByRole('button', { name: 'Save converted agent' }));

    await waitFor(() => expect(mockCreateModelAgent).toHaveBeenCalledWith({
      creationId: 'creation-id',
      modelId: 'model-1',
      name: 'Converted agent',
      servers: [{ name: 'connected-app', enabledTools: ['lookup'] }],
      systemPrompt: 'Be useful.',
    }));
    expect(mockNavigateWorkspaceRoute).toHaveBeenCalledWith(
      mockRouter,
      '/flows?flow=created-flow&mode=edit&authoringMode=advanced&workspace=game-dev',
    );
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('starts a Quick Chat from a model card and navigates into the new Talk conversation', async () => {
    mockSynthesizeQuickChat.mockReset().mockResolvedValue({
      flow: { id: 'quickchat-creation-id', name: 'Quick Chat', nodes: [], edges: [] },
    });
    mockCreateConversation.mockReset().mockResolvedValue({
      id: 'creation-id',
      title: 'Quick Chat',
      flowId: 'quickchat-creation-id',
      createdAt: 1,
      updatedAt: 1,
    });

    render(<ModelClient />);

    fireEvent.click(await screen.findByRole('button', { name: 'Quick chat model' }));
    expect(await screen.findByTestId('conversion-dialog')).toHaveTextContent('model-1undefined');

    fireEvent.click(screen.getByRole('button', { name: 'Save converted agent' }));

    await waitFor(() => expect(mockSynthesizeQuickChat).toHaveBeenCalledWith({
      conversationId: 'creation-id',
      modelId: 'model-1',
      servers: [{ name: 'connected-app', enabledTools: ['lookup'] }],
      systemPrompt: 'Be useful.',
    }));
    expect(mockCreateConversation).toHaveBeenCalledWith(expect.objectContaining({
      id: 'creation-id',
      flowId: 'quickchat-creation-id',
    }));
    expect(mockNavigateWorkspaceRoute).toHaveBeenCalledWith(
      mockRouter,
      '/chat?conversation=creation-id&workspace=game-dev',
    );
  });

  it('reuses a matching model and saves corrected credentials while keeping its identity and settings', async () => {
    render(<ModelClient />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save guided credentials' }));
    await waitFor(() => expect(mockGuidedResult).toHaveBeenCalled());
    expect(mockUpdateModel).toHaveBeenCalledWith(expect.objectContaining({
      id: 'model-1', name: 'source-model', displayName: 'Source Model', ApiKey: 'corrected-key', temperature: '0',
    }));
    expect(mockAddModel).not.toHaveBeenCalled();
    expect(mockGuidedResult).toHaveBeenCalledWith(expect.objectContaining({ success: true, created: [], existing: [expect.objectContaining({ id: 'model-1' })] }));
  });

  it('reports a credential update failure instead of claiming the existing connection is ready', async () => {
    mockUpdateModel.mockResolvedValue({ success: false, error: 'Cannot save key' });
    render(<ModelClient />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save guided credentials' }));
    await waitFor(() => expect(mockGuidedResult).toHaveBeenCalledWith(expect.objectContaining({ success: false, error: 'Cannot save key' })));
    expect(mockAddModel).not.toHaveBeenCalled();
  });

  it.each(['antigravity-cli', undefined] as const)('applies Antigravity local-login selection to an existing API-key model with adapter %s', async adapter => {
    const existing: Model = {
      id: 'existing-cli', name: 'default', displayName: 'Custom Antigravity',
      provider: 'antigravity-cli', adapter, ApiKey: 'masked-key', baseUrl: '',
      promptTemplate: 'Keep this prompt', maxTurns: 7,
    };
    mockLoadModels.mockResolvedValue([existing]);
    mockGuidedCandidate = { ...existing, id: 'new-guided', adapter: 'antigravity-cli', ApiKey: '' };
    render(<ModelClient />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save guided credentials' }));
    await waitFor(() => expect(mockGuidedResult).toHaveBeenCalled());
    expect(mockUpdateModel).toHaveBeenCalledWith(expect.objectContaining({
      id: 'existing-cli', ApiKey: '', displayName: 'Custom Antigravity',
      promptTemplate: 'Keep this prompt', maxTurns: 7,
    }));
    expect(mockAddModel).not.toHaveBeenCalled();
  });

  it('keeps repeated Antigravity local-login setup idempotent when no key is saved', async () => {
    const existing: Model = {
      id: 'existing-cli', name: 'default', provider: 'antigravity-cli', adapter: 'antigravity-cli',
      ApiKey: '', baseUrl: '', promptTemplate: '',
    };
    mockLoadModels.mockResolvedValue([existing]);
    mockGuidedCandidate = { ...existing, id: 'new-guided' };
    render(<ModelClient />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save guided credentials' }));
    await waitFor(() => expect(mockGuidedResult).toHaveBeenCalled());
    expect(mockUpdateModel).not.toHaveBeenCalled();
    expect(mockAddModel).not.toHaveBeenCalled();
  });
});
