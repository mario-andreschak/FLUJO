import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import ChatHistory from '@/frontend/components/Chat/ChatHistory';
import type { ConversationListItem } from '@/frontend/components/Chat';
import { CONVERSATION_PINS_PREFERENCE } from '@/utils/shared/conversationPins';
import { readWorkspaceUiPreference, writeWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';

jest.mock('@/frontend/contexts/ThemeContext', () => ({
  useTheme: () => ({}),
}));
// The Projects panel fetches /api/projects on its own; these tests count the
// conversation-list requests only.
jest.mock('@/frontend/components/Projects/ProjectsPanel', () => ({ __esModule: true, default: () => null }));

describe('ChatHistory', () => {
  beforeEach(() => window.localStorage.clear());

  const parent: ConversationListItem = { id: 'parent', title: 'Parent run', flowId: 'flow-a', createdAt: 1, updatedAt: 1 };
  const child: ConversationListItem = { id: 'child', title: 'Child run', flowId: 'flow-b', createdAt: 2, updatedAt: 2, parentConversationId: 'parent', rootConversationId: 'parent' };
  const recent: ConversationListItem = { id: 'recent', title: 'Recent run', flowId: null, createdAt: 3, updatedAt: 3 };
  const pinProps = {
    conversations: [recent, child, parent],
    currentConversationId: null,
    onSelectConversation: jest.fn(),
    onDeleteConversation: jest.fn(),
    onBulkDelete: jest.fn(async () => undefined),
    onNewConversation: jest.fn(),
  };
  const rowIds = (element: Element) => Array.from(element.querySelectorAll('[data-conversation-id]'))
    .map((row) => row.getAttribute('data-conversation-id'));

  it('keeps Ad-hoc and Archived wave buckets last and flat after collapsing runtime chains', async () => {
    writeWorkspaceUiPreference('flujo-ui:chat-sidebar:group', 'wave');
    const previousFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ waves: [{
      id: 'real', rootExecutionIds: ['scheduled'], nodes: [{ executionId: 'scheduled', name: 'Genuine wave' }],
    }] }) } as Response);
    try {
      const conversations: ConversationListItem[] = [
        { ...parent, id: 'adhoc-parent', title: 'Ad-hoc parent' },
        { ...child, id: 'adhoc-child', title: 'Ad-hoc child', parentConversationId: 'adhoc-parent', rootConversationId: 'adhoc-parent' },
        { ...parent, id: 'archived-parent', title: 'Archived parent', plannedExecutionId: 'deleted' },
        { ...child, id: 'archived-child', title: 'Archived child', plannedExecutionId: 'deleted', parentConversationId: 'archived-parent', rootConversationId: 'archived-parent' },
        { ...parent, id: 'wave-parent', title: 'Wave parent', plannedExecutionId: 'scheduled' },
        { ...child, id: 'wave-child', title: 'Wave child', plannedExecutionId: 'scheduled', parentConversationId: 'wave-parent', rootConversationId: 'wave-parent' },
        { ...child, id: 'wave-sibling', title: 'Wave sibling', plannedExecutionId: 'scheduled', parentConversationId: 'wave-parent', rootConversationId: 'wave-parent' },
      ];
      render(<ChatHistory {...pinProps} conversations={conversations} />);
      await screen.findByText('Genuine wave');
      expect(rowIds(screen.getByRole('list', { name: 'Conversations' }))).toEqual([
        'wave-parent', 'wave-child', 'wave-sibling', 'adhoc-child', 'adhoc-parent', 'archived-child', 'archived-parent',
      ]);
      fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
      await waitFor(() => expect(screen.queryByText('Wave child')).not.toBeInTheDocument());
      for (const label of ['Genuine wave', 'Ad hoc', 'Archived / no longer scheduled']) {
        fireEvent.click(screen.getByText(label).closest('[role="button"]')!);
      }
      await waitFor(() => expect(screen.getByText('Ad-hoc child')).toBeVisible());
      expect(screen.getByText('Archived child')).toBeVisible();
      expect(screen.getByText('Wave parent')).toBeVisible();
      expect(screen.queryByText('Wave child')).not.toBeInTheDocument();
      expect(screen.queryByText('Wave sibling')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Expand conversation chain' }));
      expect(await screen.findByText('Wave child')).toBeVisible();
      expect(screen.getByText('Wave sibling')).toBeVisible();
    } finally { global.fetch = previousFetch; }
  });

  it('identifies Persona drafts and completed runs by Persona instead of their changing Core Flow', () => {
    const conversations: ConversationListItem[] = [
      { ...recent, id: 'draft', title: 'Persona draft', personaId: 'ada' },
      { ...recent, id: 'old-core', title: 'Earlier Core', personaId: 'ada', flowId: 'core-old' },
      { ...recent, id: 'new-core', title: 'Current Core', personaId: 'ada', flowId: 'core-new' },
      parent,
    ];
    render(<ChatHistory {...pinProps} conversations={conversations} personaNames={{ ada: 'Ada' }} flowNames={{ 'flow-a': 'Writer', 'core-old': 'Old Core', 'core-new': 'New Core' }} />);
    expect(screen.getAllByText('Ada')).toHaveLength(3);
    expect(screen.queryByText('No agent')).not.toBeInTheDocument();
    expect(screen.queryByText('Old Core')).not.toBeInTheDocument();
    expect(screen.getByText('Writer')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Filters and grouping/ }));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Filter by agent' }));
    fireEvent.click(screen.getByRole('option', { name: 'Ada' }));
    expect(rowIds(screen.getByRole('list', { name: 'Conversations' }))).toEqual(['draft', 'old-core', 'new-core']);
    expect(screen.queryByText('Parent run')).not.toBeInTheDocument();
  });

  it('names workflow helpers and team members "Helper" instead of an unknown agent (#1706)', () => {
    const conversations: ConversationListItem[] = [
      { ...recent, id: 'lisbon', title: 'Lisbon', flowId: 'helper-lisbon', parentConversationId: 'parent', rootConversationId: 'parent' },
      parent,
    ];
    render(<ChatHistory {...pinProps} conversations={conversations} flowNames={{ 'flow-a': 'Writer' }} />);
    expect(screen.getByText('Helper')).toBeInTheDocument();
    expect(screen.queryByText('Unknown agent')).not.toBeInTheDocument();
  });

  it('keeps Persona grouping stable before names load and after the Persona is renamed', () => {
    writeWorkspaceUiPreference('flujo-ui:chat-sidebar:group', 'flow');
    const conversations: ConversationListItem[] = [
      { ...recent, id: 'draft', title: 'Persona draft', personaId: 'ada' },
      { ...parent, personaId: 'ada' },
    ];
    const view = render(<ChatHistory {...pinProps} conversations={conversations} />);
    expect(screen.getAllByText('Persona', { exact: true })).toHaveLength(1);
    expect(screen.queryByText('ada', { exact: true })).not.toBeInTheDocument();
    view.rerender(<ChatHistory {...pinProps} conversations={conversations} personaNames={{ ada: 'Renamed Ada' }} />);
    expect(screen.getAllByText('Renamed Ada')).toHaveLength(1);
    expect(rowIds(screen.getByRole('list', { name: 'Conversations' }))).toEqual(['draft', 'parent']);
  });

  it('keeps archived Persona identity anonymous even if a stale id and name remain loaded', () => {
    render(<ChatHistory {...pinProps} conversations={[{ ...parent, personaId: 'ada', personaArchived: true }]} personaNames={{ ada: 'Private Ada' }} flowNames={{ 'flow-a': 'Private Core' }} />);
    expect(screen.getByText('Archived Persona')).toBeInTheDocument();
    expect(screen.queryByText(/Private/)).not.toBeInTheDocument();
  });

  it.each(['none', 'chain', 'date', 'flow', 'origin'])('pins a family above other conversations in %s grouping and restores it after remount', (group) => {
    writeWorkspaceUiPreference('flujo-ui:chat-sidebar:group', group);
    const onPinsChanged = jest.fn();
    const onSelectConversation = jest.fn();
    const view = render(<ChatHistory {...pinProps} onPinsChanged={onPinsChanged} onSelectConversation={onSelectConversation} />);
    const parentRow = screen.getByText('Parent run').closest('[data-conversation-id]') as HTMLElement;
    fireEvent.click(within(parentRow).getByRole('button', { name: 'Pin conversation and children' }));

    expect(rowIds(screen.getByRole('group', { name: 'Pinned' }))).toEqual(['parent', 'child']);
    expect(rowIds(screen.getByRole('list', { name: 'Conversations' }))).toEqual(['parent', 'child', 'recent']);
    expect(screen.queryByText(/Child of/)).not.toBeInTheDocument();
    expect(onSelectConversation).not.toHaveBeenCalled();
    expect(onPinsChanged).toHaveBeenCalledTimes(1);
    expect(readWorkspaceUiPreference(CONVERSATION_PINS_PREFERENCE, [])).toEqual(['parent']);

    view.unmount();
    render(<ChatHistory {...pinProps} />);
    expect(rowIds(screen.getByRole('group', { name: 'Pinned' }))).toEqual(['parent', 'child']);
    fireEvent.click(screen.getByRole('button', { name: 'Unpin conversation and children' }));
    expect(screen.queryByRole('group', { name: 'Pinned' })).not.toBeInTheDocument();
    expect(readWorkspaceUiPreference(CONVERSATION_PINS_PREFERENCE, [])).toEqual([]);
  });

  it('includes new descendants, supports independently pinned children, and keeps pins scoped to their workspace', () => {
    writeWorkspaceUiPreference(CONVERSATION_PINS_PREFERENCE, ['parent']);
    const view = render(<ChatHistory {...pinProps} />);
    const grandchild: ConversationListItem = { ...child, id: 'grandchild', title: 'Grandchild run', parentConversationId: 'child', updatedAt: 4 };
    view.rerender(<ChatHistory {...pinProps} conversations={[grandchild, ...pinProps.conversations]} />);
    expect(rowIds(screen.getByRole('group', { name: 'Pinned' }))).toEqual(['parent', 'child', 'grandchild']);

    const childRow = screen.getByText('Child run').closest('[data-conversation-id]') as HTMLElement;
    fireEvent.click(within(childRow).getByRole('button', { name: 'Pin conversation and children' }));
    const parentRow = screen.getByText('Parent run').closest('[data-conversation-id]') as HTMLElement;
    fireEvent.click(within(parentRow).getByRole('button', { name: 'Unpin conversation and children' }));
    expect(rowIds(screen.getByRole('group', { name: 'Pinned' }))).toEqual(['child', 'grandchild']);
    view.unmount();

    window.localStorage.setItem('flujo-ui:workspace', 'other-workspace');
    render(<ChatHistory {...pinProps} />);
    expect(screen.queryByRole('group', { name: 'Pinned' })).not.toBeInTheDocument();
  });

  it('keeps a child pinned when a filter hides its parent', () => {
    writeWorkspaceUiPreference(CONVERSATION_PINS_PREFERENCE, ['parent']);
    writeWorkspaceUiPreference('flujo-ui:chat-sidebar:status', 'running');
    render(<ChatHistory {...pinProps} conversations={[parent, { ...child, status: 'running' }]} />);
    expect(rowIds(screen.getByRole('group', { name: 'Pinned' }))).toEqual(['child']);
    expect(screen.queryByText('Parent run')).not.toBeInTheDocument();
  });

  it('keeps search visible while the filter controls can be expanded and hidden', () => {
    render(
      <ThemeProvider theme={createTheme()}>
        <ChatHistory
          conversations={[]}
          currentConversationId={null}
          onSelectConversation={jest.fn()}
          onDeleteConversation={jest.fn()}
          onBulkDelete={jest.fn(async () => undefined)}
          onNewConversation={jest.fn()}
        />
      </ThemeProvider>,
    );

    expect(screen.getByPlaceholderText('Search all chats…')).toBeVisible();
    const filterToggle = screen.getByRole('button', { name: /Filters and grouping/i });
    expect(filterToggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(filterToggle);
    expect(filterToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('combobox', { name: 'Filter by origin' })).toBeInTheDocument();

    fireEvent.click(filterToggle);
    expect(filterToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByPlaceholderText('Search all chats…')).toBeVisible();
  });

  it('offers another page when unloaded conversations remain', () => {
    const onLoadMore = jest.fn(async () => undefined);
    render(
      <ThemeProvider theme={createTheme()}>
        <ChatHistory
          conversations={[]}
          totalConversations={51}
          hasMoreConversations
          onLoadMore={onLoadMore}
          currentConversationId={null}
          onSelectConversation={jest.fn()}
          onDeleteConversation={jest.fn()}
          onBulkDelete={jest.fn(async () => undefined)}
          onNewConversation={jest.fn()}
        />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Load more conversations' }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('keeps the delete action above the full-row conversation button', () => {
    const onDeleteConversation = jest.fn();
    const onSelectConversation = jest.fn();

    render(
      <ThemeProvider theme={createTheme()}>
        <ChatHistory
          conversations={[{
            id: 'conversation-1',
            title: 'Conversation one',
            flowId: null,
            createdAt: 1,
            updatedAt: 1,
            status: 'completed',
            source: 'chat',
          }]}
          currentConversationId="conversation-1"
          onSelectConversation={onSelectConversation}
          onDeleteConversation={onDeleteConversation}
          onBulkDelete={jest.fn(async () => undefined)}
          onNewConversation={jest.fn()}
        />
      </ThemeProvider>,
    );

    const deleteButton = screen.getByRole('button', { name: 'Delete conversation' });
    const secondaryAction = deleteButton.closest('.MuiListItemSecondaryAction-root');

    expect(secondaryAction).not.toBeNull();
    expect(secondaryAction).toHaveStyle({ zIndex: '2' });

    fireEvent.click(deleteButton);
    expect(onDeleteConversation).toHaveBeenCalledWith('conversation-1');
    expect(onSelectConversation).not.toHaveBeenCalled();
  });

  it('deletes one conversation and starts one chat when its button is double-clicked (#1509)', () => {
    const onDeleteConversation = jest.fn();
    const onNewConversation = jest.fn();
    const rows: ConversationListItem[] = ['first', 'second', 'third'].map((id, index) => ({
      id, title: `Chat ${id}`, flowId: null, createdAt: index, updatedAt: index,
    }));
    render(
      <ThemeProvider theme={createTheme()}>
        <ChatHistory
          conversations={rows}
          currentConversationId={null}
          onSelectConversation={jest.fn()}
          onDeleteConversation={onDeleteConversation}
          onBulkDelete={jest.fn(async () => undefined)}
          onNewConversation={onNewConversation}
        />
      </ThemeProvider>,
    );

    const [firstDelete, secondDelete] = screen.getAllByRole('button', { name: 'Delete conversation' });
    fireEvent.click(firstDelete, { detail: 1 });
    // The second click of the double-click lands on the row that moved up under the pointer.
    fireEvent.click(secondDelete, { detail: 2 });
    expect(onDeleteConversation).toHaveBeenCalledTimes(1);
    expect(onDeleteConversation).toHaveBeenCalledWith(firstDelete.closest('[data-conversation-id]')?.getAttribute('data-conversation-id'));

    const newButton = screen.getByRole('button', { name: 'New' });
    fireEvent.click(newButton, { detail: 1 });
    fireEvent.click(newButton, { detail: 2 });
    fireEvent.click(newButton, { detail: 3 });
    expect(onNewConversation).toHaveBeenCalledTimes(1);

    fireEvent.click(newButton, { detail: 0 });
    expect(onNewConversation).toHaveBeenCalledTimes(2);
  });

  it('shows only the resolved session key on keyed conversation rows', () => {
    render(
      <ThemeProvider theme={createTheme()}>
        <ChatHistory
          conversations={[
            {
              id: 'keyed', title: 'Keyed child', flowId: null,
              createdAt: 1, updatedAt: 2, status: 'completed', source: 'subflow',
              sessionKey: 'writer-main', sessionIdentity: 'parent::node::writer-main',
            },
            {
              id: 'legacy', title: 'Legacy child', flowId: null,
              createdAt: 1, updatedAt: 1, status: 'completed', source: 'subflow',
            },
          ]}
          currentConversationId={null}
          onSelectConversation={jest.fn()}
          onDeleteConversation={jest.fn()}
          onBulkDelete={jest.fn(async () => undefined)}
          onNewConversation={jest.fn()}
        />
      </ThemeProvider>,
    );

    expect(screen.getByText('session: writer-main')).toBeInTheDocument();
    expect(screen.queryByText('parent::node::writer-main')).not.toBeInTheDocument();
  });

  it('offers parent-only or cascading deletion when a conversation has descendants', async () => {
    const onDeleteConversation = jest.fn();
    const onBulkDelete = jest.fn(async () => undefined);
    render(
      <ThemeProvider theme={createTheme()}>
        <ChatHistory
          conversations={[
            {
              id: 'parent', title: 'Parent run', flowId: null,
              createdAt: 1, updatedAt: 2, status: 'completed', source: 'chat',
            },
            {
              id: 'child', title: 'Child run', flowId: null,
              createdAt: 1, updatedAt: 1, status: 'completed', source: 'subflow',
              parentConversationId: 'parent', rootConversationId: 'parent',
            },
          ]}
          currentConversationId={null}
          onSelectConversation={jest.fn()}
          onDeleteConversation={onDeleteConversation}
          onBulkDelete={onBulkDelete}
          onNewConversation={jest.fn()}
        />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete conversation' })[0]);

    expect(await screen.findByRole('dialog', { name: 'Delete conversation family?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete parent only' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete parent and children (1)' }));

    expect(onBulkDelete).toHaveBeenCalledWith(['parent', 'child']);
    expect(onDeleteConversation).not.toHaveBeenCalled();
  });

  const searchAnswer = (hits: Array<[id: string, title: string, updatedAt: number, foundText?: string]>, more = {}) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      hits: hits.map(([id, title, updatedAt, text]) => ({
        chat: { id, title, flowId: null, createdAt: 1, updatedAt, status: 'completed' },
        ...(text ? { hit: { chat: id, messageId: 'm', role: 'user', at: 1, text } } : {}),
      })),
      ...more,
    }),
  } as Response);

  it('asks the backend for the first results, for more only on demand, and keeps their order', async () => {
    jest.useFakeTimers();
    const originalFetch = global.fetch;
    const onBulkDelete = jest.fn(async () => undefined);
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(searchAnswer([['named', 'Alpha result', 1], ['said', 'Newer chat', 9, 'Say alpha again.']], { nextCursor: 'next' }))
      .mockResolvedValue(searchAnswer([['named', 'Alpha result', 1], ['said', 'Newer chat', 9, 'Say alpha again.'], ['last', 'Another chat', 5, 'Only alpha.']]));
    global.fetch = fetchMock;
    const titles = () => screen.getAllByText(/^(Alpha result|Newer chat|Another chat)$/).map(({ textContent }) => textContent);

    try {
      render(
        <ThemeProvider theme={createTheme()}>
          <ChatHistory
            conversations={[]}
            currentConversationId={null}
            onSelectConversation={jest.fn()}
            onDeleteConversation={jest.fn()}
            onBulkDelete={onBulkDelete}
            onNewConversation={jest.fn()}
          />
        </ThemeProvider>,
      );

      fireEvent.change(screen.getByPlaceholderText('Search all chats…'), {
        target: { value: 'alpha' },
      });
      await act(async () => {
        jest.advanceTimersByTime(300);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        '/v1/chat/conversations/search?q=alpha&view=all&helpers=own&limit=50',
        { signal: expect.any(AbortSignal) },
      );
      expect(titles()).toEqual(['Alpha result', 'Newer chat']);
      expect(screen.getByText('2 of 2+')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Load more conversations' }));
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        '/v1/chat/conversations/search?q=alpha&view=all&helpers=own&limit=100',
        { signal: expect.any(AbortSignal) },
      );
      expect(titles()).toEqual(['Alpha result', 'Newer chat', 'Another chat']);
      expect(screen.queryByRole('button', { name: 'Load more conversations' })).not.toBeInTheDocument();
    } finally {
      global.fetch = originalFetch;
      jest.useRealTimers();
    }
  });

  it('shows the sentence that was found, and asks again while older chats are still being read', async () => {
    jest.useFakeTimers();
    const originalFetch = global.fetch;
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(searchAnswer([['new', 'Chat new', 1, 'The walrus sleeps.']], { indexed: 0.4 }))
      .mockRejectedValueOnce(new Error('away for a moment'))
      .mockResolvedValueOnce(searchAnswer([['new', 'Chat new', 1, 'The walrus sleeps.'], ['old', 'Chat old', 1, 'An old walrus.']]));
    global.fetch = fetchMock;
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    try {
      render(
        <ThemeProvider theme={createTheme()}>
          <ChatHistory
            conversations={[]}
            currentConversationId={null}
            onSelectConversation={jest.fn()}
            onDeleteConversation={jest.fn()}
            onBulkDelete={jest.fn(async () => undefined)}
            onNewConversation={jest.fn()}
          />
        </ThemeProvider>,
      );
      fireEvent.change(screen.getByPlaceholderText('Search all chats…'), { target: { value: 'walrus' } });
      await pass(300);
      expect(screen.getByRole('button', { name: /Chat new/ })).toHaveAccessibleDescription('The walrus sleeps.');
      expect(screen.getByText(/still reading older chats/)).toBeInTheDocument();
      await pass(3000);
      expect(screen.getByText('The walrus sleeps.')).toBeInTheDocument();
      await pass(3000);
      expect(screen.getByText('An old walrus.')).toBeInTheDocument();
      expect(screen.queryByText(/still reading older chats/)).not.toBeInTheDocument();
      await pass(60_000);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      global.fetch = originalFetch;
      jest.useRealTimers();
    }
  });

  it('shows stopped helpers as Stopped (not Error) and separates Stopped from Error in the status filter (#1760)', () => {
    const conversations: ConversationListItem[] = [
      {
        id: 'stopped-helper',
        title: 'slow one',
        flowId: 'helper-1',
        status: 'error',
        recovery: {
          version: 1,
          runId: 'run-stop',
          attemptId: 'attempt-stop',
          attempt: 1,
          classification: 'cancelled',
          startedAt: 1,
          updatedAt: 10,
          failure: {
            category: 'user_cancelled',
            message: 'Execution was cancelled by the user.',
            retryable: false,
          },
        },
        createdAt: 10,
        updatedAt: 10,
      },
      {
        id: 'failed-helper',
        title: 'broken helper',
        flowId: 'helper-2',
        status: 'error',
        recovery: {
          version: 1,
          runId: 'run-fail',
          attemptId: 'attempt-fail',
          attempt: 1,
          classification: 'permanent_failure',
          startedAt: 1,
          updatedAt: 9,
          failure: {
            category: 'provider_failure',
            message: 'Provider 500',
            retryable: false,
          },
        },
        createdAt: 9,
        updatedAt: 9,
      },
    ];

    render(<ChatHistory {...pinProps} conversations={conversations} />);

    const stoppedRow = screen.getByRole('button', { name: /slow one/ });
    expect(stoppedRow.getAttribute('aria-label')).toContain('Stopped');
    expect(stoppedRow.getAttribute('aria-label')).not.toContain('Error');

    const failedRow = screen.getByRole('button', { name: /broken helper/ });
    expect(failedRow.getAttribute('aria-label')).toContain('Error');

    fireEvent.click(screen.getByRole('button', { name: /Filters and grouping/ }));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Stopped' }));
    expect(rowIds(screen.getByRole('list', { name: 'Conversations' }))).toEqual(['stopped-helper']);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Error' }));
    expect(rowIds(screen.getByRole('list', { name: 'Conversations' }))).toEqual(['failed-helper']);
  });

  it('keeps the Conversations heading single-line and lets header actions wrap cleanly when narrow (#1759)', () => {
    render(
      <ThemeProvider theme={createTheme()}>
        <ChatHistory
          conversations={[
            {
              id: 'conv-1',
              title: 'First chat',
              flowId: null,
              createdAt: 1,
              updatedAt: 1,
              status: 'completed',
              source: 'chat',
            },
          ]}
          totalConversations={3}
          currentConversationId="conv-1"
          onSelectConversation={jest.fn()}
          onDeleteConversation={jest.fn()}
          onBulkDelete={jest.fn(async () => undefined)}
          onNewConversation={jest.fn()}
          onQuickChat={jest.fn()}
          onCollapse={jest.fn()}
        />
      </ThemeProvider>,
    );

    const heading = screen.getByText('Conversations');
    expect(heading).toHaveAttribute('title', 'AGENT RUNS');
    expect(getComputedStyle(heading).whiteSpace).toBe('nowrap');

    const newButton = screen.getByRole('button', { name: 'New' });
    const actionsGroup = newButton.parentElement!;
    const header = actionsGroup.parentElement!;
    const titleGroup = header.firstElementChild as HTMLElement;

    expect(getComputedStyle(header).flexWrap).toBe('wrap');
    expect(titleGroup).toContainElement(heading);
    expect(titleGroup).not.toContainElement(newButton);
    expect(actionsGroup).toContainElement(newButton);
    expect(getComputedStyle(titleGroup).flexShrink).toBe('0');
  });

  it('lets clicks pass through conversation list tooltips so a hovered row never blocks the row below (#1852)', async () => {
    jest.useFakeTimers();
    try {
      render(
        <ThemeProvider theme={createTheme()}>
          <ChatHistory
            conversations={[
              {
                id: 'conv-b', title: 'Approval journey B', flowId: 'flow-a',
                createdAt: 2, updatedAt: 2, status: 'completed', source: 'chat',
                sessionKey: 'worker-1',
              },
              {
                id: 'conv-a', title: 'Approval journey A', flowId: 'flow-a',
                createdAt: 1, updatedAt: 1, status: 'completed', source: 'chat',
              },
            ]}
            currentConversationId="conv-b"
            onSelectConversation={jest.fn()}
            onDeleteConversation={jest.fn()}
            onBulkDelete={jest.fn(async () => undefined)}
            onNewConversation={jest.fn()}
            onQuickChat={jest.fn()}
            onCollapse={jest.fn()}
          />
        </ThemeProvider>,
      );

      const targets = [
        screen.getByText('Approval journey B'),
        screen.getAllByText('User chat')[0],
        screen.getByText('session: worker-1'),
        screen.getAllByRole('button', { name: 'Pin conversation and children' })[0],
        screen.getAllByRole('button', { name: 'Delete conversation' })[0],
        screen.getByRole('button', { name: 'Hide conversation sidebar' }),
        screen.getByRole('button', { name: 'Delete all conversations' }),
        screen.getByRole('button', { name: /Quick Chat: your AI/ }),
      ];

      for (const target of targets) {
        fireEvent.mouseOver(target);
        await act(async () => {
          jest.advanceTimersByTime(600);
        });
        const tooltip = screen.getByRole('tooltip');
        expect(tooltip).not.toHaveClass('MuiTooltip-popperInteractive');
        fireEvent.mouseLeave(target);
        await act(async () => {
          jest.advanceTimersByTime(300);
        });
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('exposes the descriptive Quick Chat accessible name on the sidebar icon button (#1770)', () => {
    const onQuickChat = jest.fn();
    render(<ChatHistory {...pinProps} conversations={[]} onQuickChat={onQuickChat} />);

    const button = screen.getByRole('button', { name: /Quick Chat: your AI/ });
    expect(button).toHaveAccessibleName(
      'Quick Chat: your AI discovers connected apps and saved agents as needed',
    );
    fireEvent.click(button);
    expect(onQuickChat).toHaveBeenCalledTimes(1);
  });
});
