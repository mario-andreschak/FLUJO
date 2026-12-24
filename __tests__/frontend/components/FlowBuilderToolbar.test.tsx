import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FlowBuilder } from '@/frontend/components/Flow/FlowManager/FlowBuilder';
import { modelService } from '@/frontend/services/model';
import { flowService } from '@/frontend/services/flow';
import { workspaceLocalStorageKey } from '@/frontend/utils/workspaceSelection';

jest.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  MarkerType: { ArrowClosed: 'arrowclosed' },
  applyNodeChanges: jest.fn((changes: unknown, nodes: unknown) => nodes),
  applyEdgeChanges: jest.fn((changes: unknown, edges: unknown) => edges),
}));

jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas', () => ({
  Canvas: ({ nodes, edges }: { nodes: any[]; edges: any[] }) => (
    <div
      data-testid="canvas"
      data-positions={nodes.map(node => `${node.id}:${node.position.x},${node.position.y}`).join('|')}
    >
      {nodes.length}:{edges.length}
    </div>
  ),
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/NodePalette', () => ({
  NodePalette: ({ onAddNode }: { onAddNode: (type: string) => void }) => (
    <>
      <button type="button" onClick={() => onAddNode('process')}>Palette Process</button>
      <button type="button" onClick={() => onAddNode('trigger')}>Palette Trigger</button>
    </>
  ),
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/FlowValidationButton', () => ({
  FlowValidationButton: () => <button type="button">Check Flow</button>,
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/FlowAssistanceDialog', () => ({
  __esModule: true,
  default: ({ open, nodeId }: { open: boolean; nodeId?: string }) => open
    ? <div data-testid="flow-assistance-dialog">{nodeId}</div>
    : null,
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ProcessNodePropertiesModal', () => {
  function MockProcessNodePropertiesModal({ open }: { open: boolean }) {
    return open ? <div data-testid="process-properties-modal" /> : null;
  }
  return MockProcessNodePropertiesModal;
});
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/MCPNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/StartNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/FinishNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/EdgePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/SubflowNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ResourceNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/SignalNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/TriggerNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/FlowVersionHistoryDialog', () => ({
  __esModule: true,
  default: ({ open }: { open: boolean }) => open ? <div data-testid="history-dialog" /> : null,
}));
jest.mock('@/frontend/components/Flow/FlowManager/ImproveFlowDialog', () => ({
  __esModule: true,
  default: ({ open, initialDescription }: { open: boolean; initialDescription: string }) => (
    open ? <div data-testid="improve-dialog">{initialDescription}</div> : null
  ),
}));
jest.mock('@/frontend/services/flow', () => ({
  flowService: {
    createStartNode: jest.fn(() => ({
      id: 'start',
      type: 'start',
      position: { x: 0, y: 0 },
      data: { label: 'Start', type: 'start' },
    })),
    createNode: jest.fn((type: string, position: { x: number; y: number }) => ({
      id: `${type}-new`,
      type,
      position,
      data: { label: 'Process Node', type, properties: { inputMode: 'full-history' } },
    })),
    generateNameForFlow: jest.fn().mockResolvedValue({ name: 'Notes helper' }),
  },
}));
jest.mock('@/frontend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => ({ error: 'not reachable' }), loadStatuses: async () => undefined } }));
jest.mock('@/frontend/services/model', () => ({
  modelService: {
    loadModels: jest.fn(() => {
      const models = [
        { id: 'model-backup', name: 'Backup AI', favorite: false },
        { id: 'model-favorite', name: 'Friendly AI', favorite: true },
      ];
      return {
        then: (resolve: (value: typeof models) => unknown) => {
          resolve(models);
          return Promise.resolve(models);
        },
      };
    }),
  },
}));
jest.mock('@/utils/shared/flowAutoRepair', () => ({
  autoRepairFlow: jest.fn((flow) => ({ flow, changes: [] })),
}));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujoPage: jest.fn(),
}));

const initialFlow: any = {
  id: 'flow-1',
  name: 'toolbar_flow',
  description: 'Toolbar regression fixture',
  nodes: [
    {
      id: 'start',
      type: 'start',
      position: { x: 0, y: 0 },
      data: { label: 'Start', type: 'start' },
    },
  ],
  edges: [],
};

describe('FlowBuilder toolbar', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem(
      workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
      JSON.stringify('advanced'),
    );
  });

  it('keeps the high-frequency authoring goals visible and flow details in the inspector', () => {
    render(
      <FlowBuilder
        initialFlow={initialFlow}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[initialFlow]}
      />,
    );

    expect(screen.getByLabelText('Agent name')).toBeInTheDocument();
    expect(screen.getByLabelText('Description')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Expert' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Expert view' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save agent' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check Flow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add node' })).toBeInTheDocument();
    expect(screen.getByLabelText('Save status: Saved')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tidy up layout' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Tidy up layout' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Repair automatically (no model)' })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: /Repair with AI/i })).toBeEnabled();
  });

  it('always exposes the Simple/Expert view toggle', () => {
    window.localStorage.setItem(
      workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
      JSON.stringify('guided'),
    );
    render(
      <FlowBuilder
        initialFlow={initialFlow}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[initialFlow]}
      />,
    );

    const modeToggle = screen.getByRole('switch', { name: 'Expert view' });
    expect(modeToggle).not.toBeChecked();
    expect(screen.getByLabelText('Guided agent builder')).toBeInTheDocument();

    fireEvent.click(modeToggle);
    expect(modeToggle).toBeChecked();
    expect(screen.getByTestId('canvas')).toBeInTheDocument();

    fireEvent.click(modeToggle);
    expect(modeToggle).not.toBeChecked();
    expect(screen.getByLabelText('Guided agent builder')).toBeInTheDocument();
  });

  it('opens flows that require expert features directly in Expert view', () => {
    window.localStorage.setItem(
      workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
      JSON.stringify('guided'),
    );
    const expertFlow = {
      ...initialFlow,
      nodes: [
        ...initialFlow.nodes,
        {
          id: 'trigger',
          type: 'trigger',
          position: { x: 0, y: -100 },
          data: { label: 'Schedule', type: 'trigger' },
        },
      ],
    };

    render(
      <FlowBuilder
        initialFlow={expertFlow as any}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[expertFlow as any]}
      />,
    );

    expect(screen.getByRole('switch', { name: 'Expert view' })).toBeChecked();
    expect(screen.getByTestId('canvas')).toBeInTheDocument();
  });

  it('honors an explicit simple-builder handoff for flows with expert features', () => {
    window.localStorage.setItem(
      workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
      JSON.stringify('advanced'),
    );
    const expertFlow = {
      ...initialFlow,
      nodes: [
        ...initialFlow.nodes,
        {
          id: 'trigger',
          type: 'trigger',
          position: { x: 0, y: -100 },
          data: { label: 'Schedule', type: 'trigger' },
        },
      ],
    };

    render(
      <FlowBuilder
        initialFlow={expertFlow as any}
        initialAuthoringMode="guided"
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[expertFlow as any]}
      />,
    );

    expect(screen.getByRole('switch', { name: 'Expert view' })).not.toBeChecked();
    expect(screen.getByLabelText('Guided agent builder')).toBeInTheDocument();
    expect(window.localStorage.getItem(workspaceLocalStorageKey('flujo-ui:flow-builder:mode')))
      .toBe(JSON.stringify('guided'));
  });

  it('retains both automatic and AI repair paths', () => {
    render(
      <FlowBuilder
        initialFlow={initialFlow}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[initialFlow]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Repair automatically (no model)' }));
    expect(screen.getByText(/Nothing to repair/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Repair with AI/i }));
    expect(screen.getByTestId('improve-dialog')).toHaveTextContent(/Repair this agent[’']s wiring/i);
  });

  it('gates saved-flow actions behind the More actions menu', () => {
    const onDelete = jest.fn();
    const { rerender } = render(
      <FlowBuilder
        initialFlow={initialFlow}
        onSave={() => {}}
        onDelete={onDelete}
        allFlows={[initialFlow]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Improve with AI' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Previous versions' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Duplicate agent' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete agent' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Previous versions' }));
    expect(screen.getByTestId('history-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete agent' }));
    expect(onDelete).toHaveBeenCalledWith('flow-1');

    rerender(
      <FlowBuilder
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[]}
      />,
    );
    expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument();
  });

  it('preserves disabled states for invalid and empty flows', () => {
    render(<FlowBuilder onSave={() => {}} onDelete={() => {}} allFlows={[]} />);

    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Save agent' })).toBeDisabled();

    expect(screen.getByRole('button', { name: 'Tidy up layout' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Tidy up layout' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Repair automatically (no model)' })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: /Repair with AI/i })).toBeEnabled();
  });

  it('renames directly and supports the Ctrl/Command-S save shortcut', async () => {
    const onSave = jest.fn().mockResolvedValue(true);
    render(
      <FlowBuilder
        initialFlow={initialFlow}
        onSave={onSave}
        onDelete={() => {}}
        allFlows={[initialFlow]}
      />,
    );

    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'renamed_flow' } });
    expect(screen.getByLabelText('Save status: Unsaved')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 's', ctrlKey: true });

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'renamed_flow' })));
    await waitFor(() => expect(screen.getByLabelText('Save status: Saved')).toBeInTheDocument());
    expect(screen.queryByText('Rename Flow')).not.toBeInTheDocument();
  });

  it('keeps changes dirty when async persistence fails', async () => {
    const onSave = jest.fn().mockResolvedValue(false);
    render(
      <FlowBuilder
        initialFlow={initialFlow}
        onSave={onSave}
        onDelete={() => {}}
        allFlows={[initialFlow]}
      />,
    );

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Still working' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save agent' }));

    await waitFor(() => expect(screen.getByLabelText('Save status: Save failed')).toBeInTheDocument());
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('coalesces rapid save shortcuts into one persistence request', async () => {
    let finishSave!: (result: boolean) => void;
    const onSave = jest.fn(() => new Promise<boolean>((resolve) => {
      finishSave = resolve;
    }));
    render(
      <FlowBuilder
        initialFlow={initialFlow}
        onSave={onSave}
        onDelete={() => {}}
        allFlows={[initialFlow]}
      />,
    );

    fireEvent.keyDown(document, { key: 's', ctrlKey: true });
    fireEvent.keyDown(document, { key: 's', ctrlKey: true });

    expect(onSave).toHaveBeenCalledTimes(1);
    finishSave(true);
    await waitFor(() => expect(screen.getByLabelText('Save status: Saved')).toBeInTheDocument());
  });

  describe('edits made while a save is running', () => {
    /** Like the agents page: the first save creates the agent, and only a later render knows it exists. */
    function openBuilder() {
      const saves: Array<{ request: string; finish: (saved: boolean) => Promise<void> }> = [];
      const builder = React.createRef<{ requestNavigation: (navigate: () => void) => void }>();
      function Page() {
        const [saved, setSaved] = React.useState(false);
        return (
          <FlowBuilder
            ref={builder}
            initialFlow={initialFlow}
            onSave={(flow) => new Promise<boolean>((resolve) => {
              saves.push({
                request: `${saved ? 'update' : 'create'} ${flow.name}`,
                finish: (ok) => act(async () => {
                  if (ok) setSaved(true);
                  resolve(ok);
                }),
              });
            })}
            onDelete={() => {}}
            allFlows={[initialFlow]}
          />
        );
      }
      render(<Page />);
      return {
        saves,
        rename: (name: string) => fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: name } }),
        pressSave: () => fireEvent.keyDown(document, { key: 's', ctrlKey: true }),
        leave: (navigate: () => void) => act(() => builder.current!.requestNavigation(navigate)),
      };
    }

    it('are saved too before "Save changes" leaves the editor', async () => {
      const { saves, rename, pressSave, leave } = openBuilder();
      const navigate = jest.fn();
      rename('first');
      pressSave();
      rename('second');
      leave(navigate);
      fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));

      await saves[0].finish(true);
      expect(saves.map(save => save.request)).toEqual(['create first', 'update second']);
      expect(navigate).not.toHaveBeenCalled();

      await saves[1].finish(true);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText('Save status: Saved')).toBeInTheDocument();
    });

    it('keep the editor open when only the earlier version could be saved', async () => {
      const { saves, rename, pressSave, leave } = openBuilder();
      const navigate = jest.fn();
      rename('first');
      pressSave();
      rename('second');
      leave(navigate);
      fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));

      await saves[0].finish(true);
      await saves[1].finish(false);
      expect(navigate).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Save status: Save failed')).toBeInTheDocument();
    });

    it('are saved when the person saves again, even after the running save failed', async () => {
      const { saves, rename, pressSave } = openBuilder();
      rename('first');
      pressSave();
      rename('second');
      pressSave();

      await saves[0].finish(false);
      expect(saves.map(save => save.request)).toEqual(['create first', 'create second']);
      await saves[1].finish(true);
      expect(screen.getByLabelText('Save status: Saved')).toBeInTheDocument();
    });

    it('stay marked as unsaved until the person saves again', async () => {
      const { saves, rename, pressSave } = openBuilder();
      rename('first');
      pressSave();
      rename('second');

      await saves[0].finish(true);
      expect(saves).toHaveLength(1);
      expect(screen.getByLabelText('Save status: Unsaved')).toBeInTheDocument();
    });
  });

  it('appends and wires a legal next step in one palette click', async () => {
    const selectedStartFlow = {
      ...initialFlow,
      nodes: [{ ...initialFlow.nodes[0], selected: true }],
    };
    render(
      <FlowBuilder
        initialFlow={selectedStartFlow}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[selectedStartFlow]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Palette Process' }));

    await waitFor(() => expect(screen.getByTestId('canvas')).toHaveTextContent('2:1'));
    expect(screen.getByLabelText('Node name')).toHaveValue('Process Node');
    expect(screen.queryByTestId('process-properties-modal')).not.toBeInTheDocument();
  });

  it('lets Add node choose a type while keeping automatic append behavior', async () => {
    const selectedStartFlow = {
      ...initialFlow,
      nodes: [{ ...initialFlow.nodes[0], selected: true }],
    };
    render(
      <FlowBuilder
        initialFlow={selectedStartFlow}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[selectedStartFlow]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Send the answer/i }));

    await waitFor(() => expect(screen.getByTestId('canvas')).toHaveTextContent('2:1'));
  });

  it('auto-aligns an opened flow on a mobile viewport without marking it dirty', async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn().mockImplementation((query: string) => ({
        matches: query === '(max-width: 899.95px)',
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });
    const mobileFlow = {
      ...initialFlow,
      nodes: [
        { ...initialFlow.nodes[0], position: { x: 600, y: 600 } },
        {
          id: 'process-existing',
          type: 'process',
          position: { x: -500, y: -500 },
          data: { label: 'Existing process', type: 'process', properties: {} },
        },
      ],
      edges: [{
        id: 'start->process',
        source: 'start',
        sourceHandle: 'start-bottom',
        target: 'process-existing',
        targetHandle: 'process-top',
        data: { edgeType: 'standard' },
      }],
    };

    render(
      <FlowBuilder
        initialFlow={mobileFlow as any}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[mobileFlow as any]}
      />,
    );

    // Mobile opening layout runs `computeAutoLayout` with `rankSep: 90`
    // (FlowBuilder/index.tsx), so rank 1 sits at the `start` node's fallback
    // height (84, see layoutGeometry NODE_SIZE_FALLBACK) + 90 = 174.
    await waitFor(() => {
      expect(screen.getByTestId('canvas').getAttribute('data-positions'))
        .toContain('start:0,0|process-existing:0,174');
    });
    expect(screen.getByLabelText('Save status: Saved')).toBeInTheDocument();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('does not create an orphan when the selected node is terminal', async () => {
    const terminalFlow = {
      ...initialFlow,
      nodes: [{
        id: 'finish',
        type: 'finish',
        position: { x: 0, y: 0 },
        selected: true,
        data: { label: 'Finish', type: 'finish' },
      }],
    };
    render(
      <FlowBuilder
        initialFlow={terminalFlow as any}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[terminalFlow as any]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Palette Process' }));

    await waitFor(() => expect(screen.getByText(/cannot lead to another step/i)).toBeInTheDocument());
    expect(screen.getByTestId('canvas')).toHaveTextContent('1:0');
  });

  it('reserves the one Trigger slot across rapid creation clicks', async () => {
    render(
      <FlowBuilder
        initialFlow={initialFlow}
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[initialFlow]}
      />,
    );

    const triggerButton = screen.getByRole('button', { name: 'Palette Trigger' });
    fireEvent.click(triggerButton);
    fireEvent.click(triggerButton);

    await waitFor(() => expect(screen.getByText(/already has a Trigger node/i)).toBeInTheDocument());
    expect(screen.getByTestId('canvas')).toHaveTextContent('2:0');
  });

  it('does not block goal creation when no AI is connected', async () => {
    window.localStorage.setItem(
      workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
      JSON.stringify('guided'),
    );
    (modelService.loadModels as jest.Mock).mockResolvedValueOnce([]);
    render(
      <FlowBuilder
        initialFlow={{ ...initialFlow, id: 'no-model-draft' }}
        isDraft
        onSave={() => {}}
        onDelete={() => {}}
        allFlows={[]}
      />,
    );

    const recipe = screen.getByLabelText('Guided agent builder');
    const goal = await within(recipe).findByLabelText('Workflow goal');
    fireEvent.change(goal, {
      target: { value: 'Explain the notes.' },
    });
    await waitFor(() => expect(within(recipe).getByRole('button', { name: 'Create goal step' })).toBeEnabled());
    expect(within(recipe).queryByText('May one of your connected AIs help build this?')).not.toBeInTheDocument();
  });

  it('asks permission, prefills the favorite model, and saves before Try', async () => {
    window.localStorage.setItem(
      workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
      JSON.stringify('guided'),
    );
    const onSave = jest.fn().mockResolvedValue(true);
    const onTry = jest.fn();
    const guidedDraft = {
      ...initialFlow,
      id: 'draft-flow',
      name: 'NewFlow1',
    };

    render(
      <FlowBuilder
        initialFlow={guidedDraft}
        isDraft
        onSave={onSave}
        onTry={onTry}
        onDelete={() => {}}
        allFlows={[]}
      />,
    );

    const recipe = screen.getByLabelText('Guided agent builder');
    expect(within(recipe).getByText('Build it like a simple recipe.')).toBeInTheDocument();
    expect(within(recipe).queryByText('WHEN')).not.toBeInTheDocument();
    expect(within(recipe).queryByText('THEN')).not.toBeInTheDocument();
    expect(within(recipe).queryByText('Try it with a real question')).not.toBeInTheDocument();
    expect(within(recipe).queryByLabelText('Workflow goal')).not.toBeInTheDocument();
    expect(within(recipe).queryByLabelText('Agent name')).not.toBeInTheDocument();
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add node' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check Flow' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Auto-Align' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Agent settings')).not.toBeInTheDocument();

    await waitFor(() => expect(modelService.loadModels).toHaveBeenCalledTimes(1));
    fireEvent.click(within(recipe).getByRole('button', { name: 'Yes, help me' }));
    expect(within(recipe).getByLabelText('AI helper')).toHaveTextContent('Friendly AI');
    const goalField = within(recipe).getByLabelText('Workflow goal');
    const nameField = within(recipe).getByLabelText('Agent name');
    expect(within(recipe).queryByText('Try it with a real question')).not.toBeInTheDocument();
    expect(goalField.compareDocumentPosition(nameField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(recipe).getByText('WHEN')).toBeInTheDocument();
    const thenLabel = within(recipe).getByText('THEN');
    expect(thenLabel).toBeInTheDocument();
    expect(goalField.compareDocumentPosition(thenLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.change(goalField, {
      target: { value: 'Summarize my notes in friendly language.' },
    });
    fireEvent.click(within(recipe).getByRole('button', { name: 'Create goal step' }));

    await waitFor(() => {
      expect(within(recipe).getByText('Summarize my notes in friendly language.')).toBeInTheDocument();
      expect(within(recipe).getByLabelText('Agent name')).toHaveValue('Notes helper');
      expect(within(recipe).getByText('Try it with a real question')).toBeInTheDocument();
    });
    expect(flowService.generateNameForFlow).toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'model-favorite',
      flow: expect.objectContaining({ description: 'Summarize my notes in friendly language.' }),
    }));
    expect(screen.getByTestId('flow-assistance-dialog')).toHaveTextContent('process-new');
    expect(screen.getByLabelText('Step settings')).toBeInTheDocument();
    fireEvent.click(within(recipe).getByRole('button', { name: 'Try my agent' }));

    await waitFor(() => expect(onTry).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.invocationCallOrder[0]).toBeLessThan(onTry.mock.invocationCallOrder[0]);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Notes helper',
      nodes: expect.arrayContaining([
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'process',
            properties: expect.objectContaining({
              promptTemplate: 'Summarize my notes in friendly language.',
              boundModel: 'model-favorite',
            }),
          }),
        }),
      ]),
      edges: expect.arrayContaining([
        expect.objectContaining({ source: 'start', target: 'process-new' }),
        expect.objectContaining({ source: 'process-new', target: 'finish-new' }),
      ]),
    }));
  });

  it('gives a self-built goal step the favorite AI so the agent can be tried at once', async () => {
    window.localStorage.setItem(
      workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
      JSON.stringify('guided'),
    );
    const onSave = jest.fn().mockResolvedValue(true);
    const onTry = jest.fn();
    render(
      <FlowBuilder
        initialFlow={{ ...initialFlow, id: 'manual-draft', name: 'NewFlow2' }}
        isDraft
        onSave={onSave}
        onTry={onTry}
        onDelete={() => {}}
        allFlows={[]}
      />,
    );

    const recipe = screen.getByLabelText('Guided agent builder');
    await waitFor(() => expect(modelService.loadModels).toHaveBeenCalled());
    fireEvent.click(within(recipe).getByRole('button', { name: 'No, I’ll build it myself' }));
    fireEvent.change(within(recipe).getByLabelText('Workflow goal'), {
      target: { value: 'List the folders you can read.' },
    });
    fireEvent.click(within(recipe).getByRole('button', { name: 'Create goal step' }));
    await waitFor(() => expect(within(recipe).getByText('List the folders you can read.')).toBeInTheDocument());
    fireEvent.change(within(recipe).getByLabelText('Agent name'), { target: { value: 'Folder helper' } });

    expect(within(recipe).queryByText(/This step still needs an AI/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('flow-assistance-dialog')).not.toBeInTheDocument();
    expect(flowService.generateNameForFlow).not.toHaveBeenCalled();
    const tryAgent = within(recipe).getByRole('button', { name: 'Try my agent' });
    await waitFor(() => expect(tryAgent).toBeEnabled());
    fireEvent.click(tryAgent);

    await waitFor(() => expect(onTry).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Folder helper',
      nodes: expect.arrayContaining([
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'process',
            properties: expect.objectContaining({
              promptTemplate: 'List the folders you can read.',
              boundModel: 'model-favorite',
            }),
          }),
        }),
      ]),
    }));
  });
});
