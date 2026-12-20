import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Model } from '@/shared/types/model';

const mockTryLoadModels = jest.fn<Promise<Model[] | null>, []>();
jest.mock('@/frontend/services/model', () => ({
  modelService: {
    tryLoadModels: (...args: []) => mockTryLoadModels(...args),
  },
}));

jest.mock('@/frontend/components/Chat/FlowSelector', () => ({
  __esModule: true,
  default: ({ onSelectFlow }: { onSelectFlow: (id: string) => void; embedded?: boolean }) => (
    <button type="button" onClick={() => onSelectFlow('flow-one')}>Flow target</button>
  ),
}));

import ChatTargetSelector from '@/frontend/components/Chat/ChatTargetSelector';

const mockFetch = jest.fn();

const personas = [
  {
    schemaVersion: 1,
    id: 'persona_active',
    name: 'Ada',
    roleVersionId: 'role-version-1',
    lifecycleState: 'idle',
    mission: 'Help with research',
    autonomyLevel: 'locked',
    interruptionPolicy: 'queue',
    provisioningState: 'ready',
    createdAt: 1,
    updatedAt: 1,
  },
  {
    schemaVersion: 1,
    id: 'persona_disabled',
    name: 'Disabled Persona',
    roleVersionId: 'role-version-1',
    lifecycleState: 'disabled',
    autonomyLevel: 'locked',
    interruptionPolicy: 'queue',
    provisioningState: 'ready',
    createdAt: 1,
    updatedAt: 1,
  },
];

const composition = {
  personaRef: 'persona_active',
  name: 'Ada',
  description: 'Research partner',
  role: {},
  coreFlowRef: 'flow-main',
  core: {
    binding: { sourceFlowRef: 'flow-main' },
    effectiveFlowRef: 'flow-main',
    readiness: { state: 'ready', issues: [] },
  },
  appRefs: [],
  memories: [],
  behaviors: [],
  behaviorCards: [
    {
      ref: 'behavior-research',
      slotKey: 'research',
      name: 'Research specialist',
      description: 'Dig deeply into a question.',
      order: 0,
      binding: { sourceFlowRef: 'flow-research' },
      effectiveFlowRef: 'flow-research',
      readiness: { state: 'ready', issues: [] },
    },
  ],
  expectedUpdatedAt: 1,
};

describe('ChatTargetSelector', () => {
  beforeAll(() => {
    Object.defineProperty(global, 'fetch', { configurable: true, writable: true, value: mockFetch });
  });

  beforeEach(() => {
    mockTryLoadModels.mockReset().mockResolvedValue([
      {
        id: 'model-gpt5',
        name: 'gpt-5',
        displayName: 'GPT-5',
        provider: 'openai',
        adapter: 'openai-responses',
        ApiKey: '',
        supportsTools: true,
      },
      {
        id: 'model-text-only',
        name: 'text-only',
        displayName: 'Text Only Model',
        provider: 'openai',
        adapter: 'openai',
        ApiKey: '',
        supportsTools: false,
      },
    ]);
    mockFetch.mockReset().mockImplementation(async (input: string) => ({
      ok: true,
      status: 200,
      json: async () => String(input).includes('/composition') ? composition : personas,
    }));
  });

  it('shares names from its existing lookup, including unavailable Personas with retained conversations', async () => {
    const onPersonaNamesLoaded = jest.fn();
    render(<ChatTargetSelector selectedFlowId={null} onSelectFlow={jest.fn()} onSelectPersona={jest.fn()} onPersonaNamesLoaded={onPersonaNamesLoaded} />);
    await waitFor(() => expect(onPersonaNamesLoaded).toHaveBeenCalledWith({ persona_active: 'Ada', persona_disabled: 'Disabled Persona' }));
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not publish a late Persona lookup after unmount', async () => {
    let resolveLookup!: (response: unknown) => void;
    mockFetch.mockReturnValue(new Promise((resolve) => { resolveLookup = resolve; }));
    const onPersonaNamesLoaded = jest.fn();
    const view = render(<ChatTargetSelector selectedFlowId={null} onSelectFlow={jest.fn()} onSelectPersona={jest.fn()} onPersonaNamesLoaded={onPersonaNamesLoaded} />);
    view.unmount();
    await act(async () => resolveLookup({ ok: true, json: async () => personas }));
    expect(onPersonaNamesLoaded).not.toHaveBeenCalled();
  });

  it('uses one trigger with Agents as the default tab and offers Personas in the second tab', async () => {
    const onSelectPersona = jest.fn();
    const onSelectFlow = jest.fn();
    render(
      <ChatTargetSelector
        selectedFlowId={null}
        onSelectFlow={onSelectFlow}
        onSelectPersona={onSelectPersona}
      />,
    );

    const targetButton = screen.getByRole('button', { name: 'Select an agent or Persona' });
    expect(screen.queryByRole('button', { name: 'Persona' })).not.toBeInTheDocument();
    fireEvent.click(targetButton);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('tab', { name: 'Agents' })).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('button', { name: 'Flow target' })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('tab', { name: 'Personas' }));
    expect(await within(dialog).findByText('Ada')).toBeInTheDocument();
    expect(within(dialog).queryByText('Disabled Persona')).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByText('Ada'));
    expect(onSelectPersona).not.toHaveBeenCalled();
    const mainRole = await within(dialog).findByText('Main role');
    expect(within(dialog).getByText('Recommended')).toBeInTheDocument();
    fireEvent.click(mainRole);
    expect(onSelectPersona).toHaveBeenCalledWith('persona_active', 'primary');
    expect(onSelectFlow).not.toHaveBeenCalled();
  });

  it('selects an Agent and closes the unified picker', async () => {
    const onSelectFlow = jest.fn();
    render(
      <ChatTargetSelector
        selectedFlowId={null}
        onSelectFlow={onSelectFlow}
        onSelectPersona={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Select an agent or Persona' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Personas' }));
    await within(dialog).findByText('Ada');
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Agents' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Flow target' }));

    expect(onSelectFlow).toHaveBeenCalledWith('flow-one');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('lets people choose a named specialist Behavior without exposing its slot key', async () => {
    const onSelectPersona = jest.fn();
    render(
      <ChatTargetSelector
        selectedFlowId={null}
        onSelectFlow={jest.fn()}
        onSelectPersona={onSelectPersona}
      />,
    );

    const targetButton = screen.getByRole('button', { name: 'Select an agent or Persona' });
    fireEvent.click(targetButton);
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Personas' }));
    fireEvent.click(await within(dialog).findByText('Ada'));

    const specialist = await within(dialog).findByText('Research specialist');
    expect(within(dialog).queryByText('research', { exact: true })).not.toBeInTheDocument();
    fireEvent.click(specialist);
    expect(onSelectPersona).toHaveBeenCalledWith('persona_active', 'research');
  });

  it('locks a selected Persona target instead of exposing a dead switch action', async () => {
    render(
      <ChatTargetSelector
        selectedFlowId={null}
        selectedPersonaId="persona_active"
        onSelectFlow={jest.fn()}
        onSelectPersona={jest.fn()}
      />,
    );

    const selected = await screen.findByRole('button', { name: /Ada/i });
    await waitFor(() => expect(selected).toBeDisabled());
    expect(screen.queryByRole('button', { name: 'Flow target' })).not.toBeInTheDocument();
  });

  it('shows the selected Behavior in ordinary language on a locked conversation', async () => {
    render(
      <ChatTargetSelector
        selectedFlowId={null}
        selectedPersonaId="persona_active"
        selectedPersonaBehaviorSlotKey="research"
        onSelectFlow={jest.fn()}
        onSelectPersona={jest.fn()}
      />,
    );

    const selected = await screen.findByRole('button', { name: /Ada.*Research specialist/i });
    expect(selected).toBeDisabled();
  });

  it('offers a Models tab when onSelectModel is provided, filters out non-tool models, and selects a model', async () => {
    const onSelectModel = jest.fn();
    render(
      <ChatTargetSelector
        selectedFlowId={null}
        onSelectFlow={jest.fn()}
        onSelectPersona={jest.fn()}
        onSelectModel={onSelectModel}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Select an agent, Persona or model' }));
    const dialog = screen.getByRole('dialog');
    const modelsTab = within(dialog).getByRole('tab', { name: 'Models' });
    fireEvent.click(modelsTab);

    expect(await within(dialog).findByText('GPT-5')).toBeInTheDocument();
    expect(within(dialog).queryByText('Text Only Model')).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByText('GPT-5'));
    expect(onSelectModel).toHaveBeenCalledWith('model-gpt5');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the bound Quick Chat model on the trigger and opens directly to the Models tab', async () => {
    render(
      <ChatTargetSelector
        selectedFlowId="quickchat-conv-1"
        selectedModelId="model-gpt5"
        isQuickChat
        onSelectFlow={jest.fn()}
        onSelectPersona={jest.fn()}
        onSelectModel={jest.fn()}
      />,
    );

    const trigger = await screen.findByRole('button', { name: /GPT-5/i });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('tab', { name: 'Models' })).toHaveAttribute('aria-selected', 'true');
  });

  it('reads the models again each time the tab opens, and offers a retry when that fails', async () => {
    const added = { id: 'model-new', name: 'new', displayName: 'Added later', provider: 'openai', adapter: 'openai' } as Model;
    mockTryLoadModels.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce([]).mockResolvedValue([added]);
    render(
      <ChatTargetSelector selectedFlowId={null} onSelectFlow={jest.fn()} onSelectPersona={jest.fn()} onSelectModel={jest.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Select an agent, Persona or model' }));
    const dialog = screen.getByRole('dialog');
    expect(mockTryLoadModels).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Models' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: /again|retry/i }));
    expect(await within(dialog).findByRole('link', { name: 'Connect AI' })).toHaveAttribute('href', '/models?add=1');

    fireEvent.click(within(dialog).getByRole('tab', { name: 'Agents' }));
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Models' }));
    expect(await within(dialog).findByText('Added later')).toBeInTheDocument();
  });

  it('hides the Models tab when onSelectModel is omitted', async () => {
    render(
      <ChatTargetSelector
        selectedFlowId={null}
        onSelectFlow={jest.fn()}
        onSelectPersona={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Select an agent or Persona' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('tab', { name: 'Models' })).not.toBeInTheDocument();
  });
});
