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
  default: ({ onSelectFlow }: { onSelectFlow: (id: string, name?: string) => void; embedded?: boolean }) => (
    <button type="button" onClick={() => onSelectFlow('flow-one', 'Flow One')}>Flow target</button>
  ),
}));

import ChatTargetSelector from '@/frontend/components/Chat/ChatTargetSelector';
import { MeetingRequestError } from '@/frontend/services/meetings';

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
  {
    schemaVersion: 1,
    id: 'persona_failed',
    name: 'Failed Persona',
    roleVersionId: 'role-version-1',
    lifecycleState: 'error',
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
    await waitFor(() => expect(onPersonaNamesLoaded).toHaveBeenCalledWith({ persona_active: 'Ada', persona_disabled: 'Disabled Persona', persona_failed: 'Failed Persona' }));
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
    expect(within(dialog).getByText('Disabled Persona')).toBeInTheDocument();
    expect(within(dialog).getByText('Failed Persona')).toBeInTheDocument();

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

  describe('second opinion', () => {
    const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body) });
    let useHere: () => unknown;
    let peers: unknown[];
    let checked: unknown;

    beforeEach(() => {
      peers = [];
      useHere = () => json({ kind: 'model', machineId: MACHINE, localId: 'model-gpt5', name: 'Small model · Fly.io 1', updated: false });
      mockFetch.mockImplementation(async (input: string) => {
        const url = String(input);
        if (url.includes('/api/fleet/directory')) {
          return json({ machines: [{
            machineId: MACHINE, name: 'Fly.io 1', kind: 'fly', isThis: false, state: 'online', scopesHeld: ['models'],
            offers: { models: [{ id: 'small', name: 'Small model', callAs: 'model-Small model' }], agents: [], tools: [] },
          }] });
        }
        if (url.includes('/use')) return useHere();
        if (url.includes('/api/a2a/peers/')) return json({ peer: checked });
        if (url.includes('/api/a2a/peers')) return json({ peers });
        return json(url.includes('/composition') ? composition : personas);
      });
    });

    const open = (props: Partial<React.ComponentProps<typeof ChatTargetSelector>> = {}) => {
      const onStartConsult = jest.fn();
      const onSelectModel = jest.fn();
      render(<ChatTargetSelector selectedFlowId="flow-lead" onSelectFlow={jest.fn()} onSelectPersona={jest.fn()} onSelectModel={onSelectModel} onStartConsult={onStartConsult} {...props} />);
      return { onStartConsult, onSelectModel };
    };

    const choose = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Choose who to ask' }));
      return screen.getByRole('dialog');
    };

    it('asks another AI with one click, without a dialog', async () => {
      const { onStartConsult } = open();
      fireEvent.click(screen.getByRole('button', { name: 'Ask another AI' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Ask another AI' })).toBeEnabled());
      expect(onStartConsult.mock.calls).toEqual([[{}]]);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('works with the next click when a start failed', async () => {
      const { onStartConsult } = open();
      onStartConsult.mockRejectedValueOnce(new Error('FLUJO is starting.'));
      fireEvent.click(screen.getByRole('button', { name: 'Ask another AI' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('This did not work: FLUJO is starting.')).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Ask' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(onStartConsult.mock.calls).toEqual([[{}], [{}]]);
    });

    it('says how to get another AI when there is none', async () => {
      const { onStartConsult } = open();
      onStartConsult.mockRejectedValueOnce(new MeetingRequestError('There is no other AI.', 'no_other_ai'));
      fireEvent.click(screen.getByRole('button', { name: 'Ask another AI' }));
      const dialog = await screen.findByRole('dialog');
      const hint = within(dialog).getByRole('alert');
      expect(hint).toHaveTextContent('You have no other AI yet.');
      expect(within(hint).getByRole('link', { name: 'Connect AI' })).toHaveAttribute('href', '/models?add=1');
      expect(within(dialog).queryByText(/Without a choice FLUJO asks the best other AI/)).not.toBeInTheDocument();
    });

    it('asks an Agent by its name, a machine\'s model by its offer and one Persona behaviour at a time', async () => {
      const { onStartConsult } = open();
      const dialog = choose();
      expect(within(dialog).getByRole('textbox', { name: 'Your question (optional)' })).not.toHaveAttribute('maxlength');
      fireEvent.click(within(dialog).getByRole('tab', { name: 'Agents' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Flow target' }));

      fireEvent.click(within(dialog).getByRole('tab', { name: 'Other machines' }));
      fireEvent.click(await within(dialog).findByRole('button', { name: /Small model/ }));

      fireEvent.click(within(dialog).getByRole('tab', { name: 'Personas' }));
      fireEvent.click(await within(dialog).findByText('Ada'));
      fireEvent.click(await within(dialog).findByText('Main role'));
      fireEvent.click(await within(dialog).findByText('Help with research'));
      fireEvent.click(await within(dialog).findByText('Research specialist'));

      fireEvent.click(within(dialog).getByRole('button', { name: 'Ask' }));
      await waitFor(() => expect(onStartConsult).toHaveBeenCalledTimes(1));
      expect(onStartConsult.mock.calls[0][0].participants).toEqual([
        { name: 'Flow One', flowId: 'flow-one' },
        { name: 'Small model · Fly.io 1', fleet: { machineId: MACHINE, target: 'model-Small model', targetKind: 'model' } },
        { name: 'Ada · Research specialist', personaId: 'persona_active', behaviorSlotKey: 'research', behaviorName: 'Research specialist' },
      ]);
    });

    it('takes several AIs at once, each with its own tick', async () => {
      mockTryLoadModels.mockResolvedValue(['one', 'two'].map((name) => ({ id: name, name: `${name}-name`, displayName: name, provider: 'openai', adapter: 'openai', ApiKey: '', supportsTools: true })));
      const { onStartConsult } = open();
      const dialog = choose();
      fireEvent.click(within(dialog).getByRole('tab', { name: 'Models' }));
      fireEvent.click(await within(dialog).findByText('one'));
      fireEvent.click(within(dialog).getByText('two'));
      expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Ask' }));
      await waitFor(() => expect(onStartConsult.mock.calls[0][0].participants).toHaveLength(2));
    });

    it('says why nobody was asked and keeps the question and the guests', async () => {
      const { onStartConsult } = open();
      onStartConsult.mockRejectedValueOnce(new Error('This chat could not be read.'));
      const dialog = choose();
      const question = within(dialog).getByRole('textbox', { name: 'Your question (optional)' });
      fireEvent.change(question, { target: { value: 'May we ship on Tuesday?' } });
      fireEvent.click(within(dialog).getByRole('tab', { name: 'Agents' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Flow target' }));
      const start = within(dialog).getByRole('button', { name: 'Ask' });
      fireEvent.click(start);

      expect(await within(dialog).findByText('This did not work: This chat could not be read.')).toBeVisible();
      expect(question).toHaveValue('May we ship on Tuesday?');
      fireEvent.click(start);
      await waitFor(() => expect(onStartConsult).toHaveBeenCalledTimes(2));
      expect(onStartConsult.mock.calls[1]).toEqual(onStartConsult.mock.calls[0]);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('is offered in the chat of an agent with memory too, whose name stays locked', async () => {
      const { onStartConsult } = open({ selectedFlowId: null, selectedPersonaId: 'persona_active' });
      expect(await screen.findByRole('button', { name: /Ada/ })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Ask another AI' }));
      await waitFor(() => expect(onStartConsult).toHaveBeenCalledWith({}));
    });

    it('makes a machine\'s model usable here when it becomes the chat\'s model', async () => {
      const { onSelectModel } = open();
      fireEvent.click(screen.getByRole('button', { name: 'Select an agent' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('tab', { name: 'Other machines' }));
      fireEvent.click(await within(dialog).findByRole('button', { name: /Small model/ }));
      await waitFor(() => expect(onSelectModel).toHaveBeenCalledWith('model-gpt5'));
      const call = mockFetch.mock.calls.find(([url]) => String(url).includes('/use'));
      expect(JSON.parse(call![1].body)).toEqual({ kind: 'model', id: 'model-Small model' });
    });

    it.each([['its AI here', 'model-peer'], ['its AI here made again when somebody deleted that', undefined]])('makes an outside agent the lead of the chat through %s', async (_how, localModelId) => {
      const agent = {
        id: 'peer-1', name: 'Research peer', url: 'https://peer.example.com', cardUrl: '', endpointUrl: 'https://peer.example.com/a2a', localModelId,
        card: { name: 'Research peer', description: 'Reads papers', skills: [{ id: 'read', name: 'Read' }, { id: 'compare', name: 'Compare' }] },
      };
      peers = [agent];
      checked = { ...agent, localModelId: 'model-peer' };
      const { onSelectModel } = open();
      fireEvent.click(screen.getByRole('button', { name: 'Select an agent' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('tab', { name: 'Other machines' }));
      fireEvent.click(await within(dialog).findByRole('button', { name: /Research peer/ }));
      await waitFor(() => expect(onSelectModel).toHaveBeenCalledWith('model-peer'));
      expect(onSelectModel).toHaveBeenCalledTimes(1);
    });

    it('keeps the choice open and says what is wrong when that machine refuses', async () => {
      useHere = () => json({ error: 'No.', problem: { code: 'PEER_UNREACHABLE', message: 'No.', at: '2026-12-01T00:00:00.000Z' } }, 502);
      const { onSelectModel } = open();
      fireEvent.click(screen.getByRole('button', { name: 'Select an agent' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('tab', { name: 'Other machines' }));
      fireEvent.click(await within(dialog).findByRole('button', { name: /Small model/ }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Check that it is switched on');
      expect(onSelectModel).not.toHaveBeenCalled();
      expect(within(dialog).getByRole('button', { name: /Small model/ })).toBeEnabled();
    });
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
