import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { DetailsPart } from '@/frontend/chat/details/place';
import { chatService } from '@/frontend/services/chat';
import type { ModelTurnInspection } from '@/frontend/services/chat/modelTurnInspection';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import type { ChatHelper } from '@/shared/types/chatPage';
import type { FileChanges, FileStep } from '@/shared/types/earlierFiles';
import { ULTRATEAM_GOAL_TASK, type UltrateamView } from '@/shared/types/ultrateam';
import { aWhile } from '../../chat/chatWindow';
import { StandInApiError, standInSetup } from '../../chat/standInServer';
import { chatWithDetails, click, doing } from './detailsPage';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';
import { showDetails } from '../../../helpers/showDetails';
import { changedFile, changesOf } from '../../../helpers/changedFile';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/Chat/ModelTurnJsonPreview', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  __esModule: true, default: ({ toolResultContent }: { toolResultContent: string }) => <p>{`App shows ${toolResultContent}`}</p>,
}));
jest.mock('@/frontend/components/Chat/ExecutedFlowPanel', () => ({
  __esModule: true,
  default: ({ flowId, executedNodeIds, workingNodeId }: { flowId: string; executedNodeIds: string[]; workingNodeId?: string }) => (
    <p>{`Path of ${flowId}: ${executedNodeIds.join()}${workingNodeId ? `, now ${workingNodeId}` : ''}`}</p>
  ),
}));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  letTheBrowserMeasure();
});

const section = (name: string | RegExp) => within(screen.getByRole('region', { name }));
const press = (name: string | RegExp, inside: Pick<typeof screen, 'getByRole'> = screen) =>
  click(inside.getByRole('button', { name }));

async function openedAt(part: DetailsPart, prepare?: (chat: ReturnType<typeof chatWithDetails>) => void) {
  const chat = chatWithDetails();
  chat.reads.give('goal', { goal: null });
  prepare?.(chat);
  const page = await chat.show();
  await doing(() => page.details().open({ part }));
  return { ...chat, page };
}

const says = (chat: Awaited<ReturnType<typeof openedAt>>, facts: Parameters<typeof chat.server.event>[1]) =>
  doing(() => chat.server.event('a', facts));

/** Lets answers of the panel wait until a test lets them go on. */
function slowly<Answer>(answer: () => Answer) {
  const held: Array<() => void> = [];
  const wait = { isSlow: false, release: () => { for (const goOn of held.splice(0)) goOn(); } };
  const answers = async () => {
    if (wait.isSlow) await new Promise<void>(resolve => { held.push(resolve); });
    return answer();
  };
  return Object.assign(wait, { answers });
}

const fails = () => { throw new StandInApiError('It broke', 500); };

describe('Apps', () => {
  it('an open app goes back too when the chat goes back, and says when nothing of it is left', async () => {
    const drawn = (id: string, content: string) =>
      ({ id, role: 'tool' as const, content, timestamp: Number(id.slice(1)), ui: { serverName: 'maps', uri: 'ui://map' } });
    const chat = await openedAt('apps', ({ server }) => {
      server.addMessage('a', drawn('m1', 'Rome'));
      server.addMessage('a', drawn('m2', 'Milan'));
    });
    await doing(() => chat.page.details().openApp({ serverName: 'maps', uri: 'ui://map', messageId: 'm2' }));
    expect(await screen.findByText('App shows Milan')).toBeVisible();
    await doing(() => chat.server.goBack('a', 1));
    expect(await screen.findByText('App shows Rome')).toBeVisible();
    await doing(() => chat.server.goBack('a', 1));
    expect(await screen.findByText('This is no longer there.')).toBeVisible();
    expect(screen.queryByText(/App shows/)).toBeNull();
  });
});

describe('Progress', () => {
  it('leads from a chat with an agent with memory to the goals of the agent', async () => {
    await openedAt('progress', ({ server }) => {
      server.changeSetup('a', { ...standInSetup, answerer: { kind: 'memory', id: 'mia', name: 'Mia' } });
    });
    expect(await screen.findByRole('link', { name: 'Open its goals' })).toHaveAttribute('href', expect.stringMatching(/^\/personas\/mia\?area=tasks/));
    expect(screen.queryByRole('button', { name: 'Set a goal' })).toBeNull();
  });

  it('shows the goal the chat has beside the goals of its agent with memory', async () => {
    const goal = { id: 'g', conversationId: 'a', text: 'Make it fast', state: 'paused', pause: { reason: 'nobody', at: 1 }, rounds: 2, createdAt: 1, updatedAt: 1, quietRounds: 0, failedRounds: 0 };
    await openedAt('progress', ({ server, reads }) => {
      server.changeSetup('a', { ...standInSetup, answerer: { kind: 'memory', id: 'mia', name: 'Mia' } });
      reads.give('goal', { goal });
    });
    expect(await screen.findByText('Make it fast')).toBeVisible();
    expect(screen.getByText('Paused: the agent is gone. Choose who answers from here on')).toBeVisible();
    for (const name of ['Go on', 'Change', 'Remove']) expect(screen.getByRole('button', { name })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open its goals' })).toBeVisible();
  });

  it('shows the goal, takes a change of it, and reads it again only when it is another one', async () => {
    const goal = { id: 'g', conversationId: 'a', text: 'Make it fast', state: 'active', rounds: 2, createdAt: 1, updatedAt: 1, quietRounds: 0, failedRounds: 0 };
    let now: Partial<typeof goal> | null = goal;
    const given: unknown[] = [];
    const chat = await openedAt('progress', ({ reads }) => {
      reads.give('goal', () => ({ goal: now }));
      reads.give('PATCH goal', (sent: unknown) => { given.push(sent); now = { ...goal, state: 'paused' }; return { goal: now }; });
      reads.give('POST goal', (sent: unknown) => { given.push(sent); now = { ...goal, ...(sent as object) }; return { goal: now }; });
      reads.give('DELETE goal', () => { now = null; return { goal: null }; });
    });
    expect(await screen.findByText('Make it fast')).toBeVisible();
    await says(chat, { type: 'message', message: { id: 'm', role: 'assistant', content: 'Still working' } });
    expect(chat.reads.asked.filter(asked => asked === 'GET /v1/chat/conversations/a/goal')).toHaveLength(1);

    await press('Pause');
    expect(await screen.findByRole('button', { name: 'Go on' })).toBeVisible();
    await press('Change');
    fireEvent.change(screen.getByRole('textbox', { name: 'What should be reached?' }), { target: { value: 'Make it faster' } });
    await press('Save');
    expect(await screen.findByText('Make it faster')).toBeVisible();
    expect(given).toEqual([expect.objectContaining({ action: 'pause' }), expect.objectContaining({ text: 'Make it faster' })]);

    now = { ...goal, text: 'Changed by the agent' };
    await says(chat, { type: 'goal:update' });
    expect(await screen.findByText('Changed by the agent')).toBeVisible();
    await press('Remove');
    expect(await screen.findByRole('button', { name: 'Set a goal' })).toBeVisible();
  });

  it('says why a press did not work, where it was pressed, and keeps the rest', async () => {
    await openedAt('progress', ({ reads }) => {
      reads.give('goal', { goal: { id: 'g', text: 'Make it fast', state: 'active', rounds: 1 } });
    });
    await screen.findByText('Make it fast');
    await press('Pause');
    const problem = await screen.findByRole('alert');
    expect(problem.textContent).toContain('That did not work. Try again.');
    expect(screen.queryByText('Not found')).toBeNull();
    await showDetails(problem);
    expect(within(problem).getByText('Not found')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled();
    expect(screen.getByText('Make it fast')).toBeVisible();
  });

  it('keeps a goal somebody writes, whatever happens to the goal and to the page', async () => {
    let goal: object | null = null;
    const chat = await openedAt('progress', ({ reads }) => {
      reads.give('goal', () => ({ goal }));
      reads.give('POST goal', (sent: unknown) => { goal = { id: 'g', state: 'active', rounds: 0, ...(sent as object) }; return { goal }; });
    });
    await press('Set a goal');
    const field = () => screen.getByRole('textbox', { name: 'What should be reached?' });
    const sections = () => screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent);
    expect(document.activeElement).toBe(field());
    expect(sections().at(-1)).toBe('Goal');
    fireEvent.change(field(), { target: { value: 'My long text' } });
    const written = field();
    goal = { id: 'g', text: 'Of the agent', state: 'active', rounds: 1 };
    await says(chat, { type: 'goal:update' });
    expect(sections()[0]).toBe('Goal');
    expect(field()).toBe(written);
    expect(document.activeElement).toBe(written);
    chat.page.unmount();
    await chat.show();
    expect(await screen.findByDisplayValue('My long text')).toBeVisible();
    await press('Save');
    expect(await screen.findByText('My long text')).toBeVisible();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change' }));
  });

  it('says that the server is in trouble, not that there is nothing', async () => {
    let isBroken = true;
    const chat = await openedAt('progress', ({ reads }) => {
      reads.give('goal', () => isBroken ? fails() : { goal: { id: 'g', text: 'Make it fast', state: 'active', rounds: 1 } });
    });
    const goal = await waitFor(() => section('Goal'));
    expect(goal.getByText('This could not be loaded yet. FLUJO keeps trying.')).toBeVisible();
    expect(screen.queryByText(/When the agent makes a list of tasks/)).toBeNull();
    isBroken = false;
    await act(async () => { await jest.advanceTimersByTimeAsync(aWhile); });
    expect(section('Goal').getByText('Make it fast')).toBeVisible();
    expect(chat.reads.count('/goal')).toBeGreaterThan(1);
  });

  it('shows what the person always allowed in this chat, reads it again after an answer, and takes it back', async () => {
    const given = { id: 'one', app: 'Shell', tool: 'run', reason: 'publish', only: 'git push', allowedAt: 1, place: { folder: '/shop' } };
    let permissions: unknown[] = [];
    const chat = await openedAt('progress', ({ reads, server }) => {
      reads.give('/api/permissions', () => ({ permissions, atLeast: 'never', mayChangeAtLeast: false }));
      reads.give('DELETE /api/permissions', () => {
        permissions = [];
        return { permissions, atLeast: 'never', mayChangeAtLeast: false };
      });
      server.ask('a', 'push', { kind: 'approval', text: 'run', actions: ['approve', 'always'] });
    });
    await waitFor(() => expect(chat.reads.count('/api/permissions')).toBeGreaterThan(0));
    expect(screen.queryByRole('region', { name: 'Always allowed here' })).toBeNull();
    permissions = [given];
    await doing(() => chat.server.answer('push', { action: 'approve' }));
    const allowed = await waitFor(() => section('Always allowed here'));
    expect(allowed.getByText('git push')).toBeVisible();
    await press('Take back: git push', allowed);
    await waitFor(() => expect(allowed.queryByText('git push')).toBeNull());
    expect(allowed.getByRole('status')).toHaveTextContent('Taken back. The next time, you are asked again.');
  });

  it('shows the to-do list as it is now', async () => {
    const todo = (id: string, status: string) => ({ id, content: `Task ${id}`, status, createdAt: 1, updatedAt: 1 });
    const chat = await openedAt('progress', ({ server }) => {
      server.startRun('a');
      server.event('a', { type: 'todo:update', todos: [todo('1', 'in_progress'), todo('2', 'pending')] });
    });
    expect(section('To do · 0 of 2').getByText('Working')).toBeInTheDocument();
    await says(chat, { type: 'todo:update', todos: [todo('1', 'done'), todo('2', 'in_progress')] });
    expect(section('To do · 1 of 2').getByText('Done')).toBeInTheDocument();
  });

  it('shows the to-do list while the rest is still on its way, and leads nobody away once all of it is there', async () => {
    const goal = slowly(() => ({ goal: null }));
    goal.isSlow = true;
      const chat = await openedAt('progress', ({ server, reads }) => {
      server.event('a', { type: 'todo:update', todos: [{ id: '1', content: 'Measure', status: 'pending', createdAt: 1, updatedAt: 1 }] });
      reads.give('goal', goal.answers);
    });
    expect(screen.getByText('Measure')).toBeVisible();
    expect(screen.getByText('Loading')).toBeVisible();
    await doing(() => chat.page.details().open({ part: 'progress', section: 'helpers' }));
    await doing(() => goal.release());
    expect(screen.queryByText('Loading')).toBeNull();
    await doing(() => screen.getByRole('button', { name: 'Set a goal' }).focus());
    await doing(() => {
      chat.server.addChat({ id: 'one', title: 'Helper one', parentConversationId: 'a' });
      chat.server.changeRow('a', { helpers: { total: 1, working: 0, waiting: 0 } });
    });
    expect(section('Helpers · 1').getByText('Helper one')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Set a goal' })).toHaveFocus();
  });

  it('shows teams and workflows and lets the person pause and stop a team', async () => {
    const team: UltrateamView = {
      teamId: 't', conversationId: 'a', title: 'Fast team', goal: 'Fast', status: 'working', createdAt: Date.now(),
      members: [{ name: 'ana', role: 'builder', state: 'working', childConversationId: 'c-ana', turns: 1, unread: 0 }],
      tasks: [
        { taskId: 'part', title: 'A part', reviewer: 'rita', status: 'running', column: 'doing', checklistItems: [{ content: 'Not the whole job', status: 'done' }] },
        {
          taskId: ULTRATEAM_GOAL_TASK, title: 'Fast', reviewer: 'rita', status: 'running', column: 'doing',
          checklistItems: [{ content: 'Measure', status: 'done' }, { content: 'Repair', status: 'pending' }, { content: 'Dropped', status: 'cancelled' }],
        },
      ],
    };
    const chat = await openedAt('progress', ({ reads, server }) => {
      server.teams.set('a', [team]);
      reads.give('GET /api/ultrateam', () => ({ teams: [structuredClone(team)] }));
      reads.give('workflows', { runs: [{
        runId: 'w', name: 'Check pages', status: 'paused', enteredPhases: ['Measure'], phases: [], helpers: [], logs: [],
        helperCount: 2, usage: {}, createdAt: Date.now(), updatedAt: Date.now(),
      }] });
    });
    const teams = await waitFor(() => section('AI team'));
    expect(teams.getByRole('button', { name: /Fast team.*1 member works · 0 of 2 tasks done/ })).toBeVisible();
    await press('Pause', teams);
    expect(await teams.findByRole('button', { name: 'Go on' })).toBeVisible();
    expect(team.status).toBe('paused');
    expect(section('Helpers at work').getByRole('button', { name: /Paused.*Check pages.*Measure · 2 helpers/ })).toBeVisible();

    const before = chat.reads.count('GET /api/ultrateam');
    await says(chat, { type: 'team:update', teamId: 't' });
    expect(chat.reads.count('GET /api/ultrateam')).toBe(before + 1);
    await press(/Check pages/);
    expect(screen.getByRole('heading', { name: 'Check pages' })).toBeVisible();
  });

  it('shows helpers with those that need somebody first, stops one, and opens its chat', async () => {
    const helper = (id: string, facts: Partial<ChatHelper>): Partial<ChatHelper> & { id: string } => ({
      id, title: `Helper ${id}`, flowId: null, createdAt: 1, updatedAt: 2, status: 'completed', parentConversationId: 'a', rootConversationId: 'a', ...facts,
    });
    const chat = await openedAt('progress', ({ server }) => {
      server.addChat(helper('done', {}));
      server.addChat(helper('busy', {}));
      server.startRun('busy');
      server.addChat(helper('asks', { status: 'awaiting_tool_approval', waitingFor: 'approval', waitingText: 'files__run_npm' }));
    });
    const helpers = await waitFor(() => section('Helpers · 3'));
    expect(helpers.getAllByRole('listitem').map(item => within(item).getAllByText(/^Helper /)[0].textContent)).toEqual(['Helper asks', 'Helper busy', 'Helper done']);
    expect(helpers.getByRole('button', { name: /Helper asks.*Wants to use files run npm/ })).toBeVisible();
    const busy = within(helpers.getAllByRole('listitem')[1]);
    await doing(() => chat.server.changeRow('busy', { activity: { key: 'chat.step.read', values: { target: 'a.ts' } } }));
    expect(busy.getByRole('button', { name: /Helper busy.*Reading a\.ts/ })).toBeVisible();
    await press('Stop', busy);
    expect(chat.server.row('busy').status).not.toBe('running');
    await press(/Helper done/, helpers);
    expect(await screen.findByText('Talk of done')).toBeVisible();
  });

  it('lets a stopped helper go on by itself, and a member of a team only with its team', async () => {
    const stopped = { status: 'error', parentConversationId: 'a', recovery: { classification: 'cancelled' } } as Partial<ChatHelper>;
    await openedAt('progress', ({ reads, server }) => {
      server.addChat({ ...stopped, id: 'alone', title: 'Alone' });
      server.addChat({ ...stopped, id: 'c-rita', title: 'rita' });
      reads.give('GET /api/ultrateam', () => ({ teams: [{
        teamId: 't', conversationId: 'a', goal: 'Fast', status: 'stopped', createdAt: 1, tasks: [],
        members: [{ name: 'rita', role: 'reviewer', state: 'stopped', childConversationId: 'c-rita', turns: 1, unread: 0 }],
      } satisfies UltrateamView] }));
    });
    const helpers = await waitFor(() => section('Helpers · 2'));
    expect(helpers.getAllByRole('button', { name: 'Go on' })).toHaveLength(1);
    const rita = helpers.getAllByRole('listitem').find(item => item.textContent?.includes('rita'))!;
    expect(within(rita).queryByRole('button', { name: 'Go on' })).toBeNull();
    expect(section('AI team').getByRole('button', { name: 'Go on' })).toBeVisible();
  });

  it('says so when a helper could not be stopped, and lets the person try again', async () => {
    const chat = await openedAt('progress', ({ server }) => {
      server.addChat({ id: 'busy', title: 'Busy', parentConversationId: 'a' });
      server.startRun('busy');
    });
    const helpers = await waitFor(() => section('Helpers · 1'));
    chat.network.refuseNext('stopChat', 500, 'It broke');
    await press('Stop', helpers);
    expect(helpers.getByRole('alert').textContent).toContain('The chat could not be stopped. Try again.');
    await press('Stop', helpers);
    expect(helpers.queryByRole('alert')).toBeNull();
    expect(chat.server.row('busy').status).toBe('completed');

    await doing(() => chat.server.startRun('busy'));
    await press('Stop', helpers);
    expect(chat.server.row('busy').status).toBe('completed');
  });

  it('shows what a helper does as it changes, and leaves the cards in their places while somebody points at them', async () => {
    const chat = await openedAt('progress', ({ server }) => {
      for (const id of ['first', 'second']) {
        server.addChat({ id, title: `Helper ${id}`, parentConversationId: 'a' });
        server.startRun(id);
      }
    });
    const helpers = await waitFor(() => section('Helpers · 2'));
    const names = () => helpers.getAllByRole('listitem').map(item => within(item).getAllByText(/^Helper /)[0].textContent);
    expect(names()).toEqual(['Helper second', 'Helper first']);
    const list = helpers.getByRole('list').parentElement!;
    await doing(() => fireEvent.pointerEnter(list));
    await doing(() => chat.server.finishRun('second'));
    await says(chat, { type: 'subflow:done', subflowId: 'second', status: 'completed' });
    expect(within(helpers.getAllByRole('listitem')[0]).getByText('Done', { selector: '.detail' })).toBeVisible();
    expect(names()).toEqual(['Helper second', 'Helper first']);
    await doing(() => fireEvent.pointerLeave(list));
    expect(names()).toEqual(['Helper first', 'Helper second']);
  });
});

describe('The chats that belong together', () => {
  /** The opened chat is a helper of another one, and has a helper itself. */
  async function openedFamily() {
    const chat = await openedAt('progress', ({ server }) => {
      server.addChat({ id: 'top', title: 'The first chat', helpers: { total: 2, working: 0, waiting: 0 } });
      server.changeRow('a', { parentConversationId: 'top', rootConversationId: 'top' });
      server.addChat({ id: 'one', title: 'Helper one', parentConversationId: 'a', rootConversationId: 'top' });
    });
    await press('Show all of them');
    return chat;
  }
  const row = (title: string) => screen.getByRole('button', { name: new RegExp(title) }).closest('li')!;

  it('stand as one list, each with its helpers below it, and say which one is open', async () => {
    await openedFamily();
    await waitFor(() => row('The first chat'));
    expect(row('The first chat').textContent).toContain('Main chat');
    expect(row('The first chat').contains(row('My chat'))).toBe(true);
    expect(row('My chat').getAttribute('aria-current')).toBe('true');
    expect(row('My chat').textContent).toContain('This chat');
    expect(row('My chat').contains(row('Helper one'))).toBe(true);
  });

  it('lead from the opened chat back to its talk, and show the others in the panel', async () => {
    const chat = await openedFamily();
    await waitFor(() => row('My chat'));
    await press(/My chat/);
    expect(screen.queryByText('Talk of a')).toBeNull();
    expect(chat.page.details().isOpen).toBe(false);
    await doing(() => chat.page.details().open());
    await press(/The first chat/);
    expect(await screen.findByText('Talk of top')).toBeVisible();
  });

  it('follow helpers that start and finish in the background', async () => {
    const { server } = await openedFamily();
    await waitFor(() => row('Helper one'));
    await doing(() => {
      server.addChat({ id: 'two', title: 'Helper two', status: 'running', parentConversationId: 'top', rootConversationId: 'top' });
      server.changeRow('top', { helpers: { total: 3, working: 1, waiting: 0 } });
    });
    expect(row('Helper two').textContent).toContain('Working');
    await doing(() => {
      server.changeRow('two', { status: 'completed' });
      server.changeRow('top', { helpers: { total: 3, working: 0, waiting: 0 } });
    });
    expect(row('Helper two').textContent).toContain('Done');
  });

  it('are named only where there are some', async () => {
    await openedAt('progress');
    expect(await screen.findByText(/you see them here/)).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Connected chats' })).toBeNull();
  });
});

const resource = (id: string, facts: object) => ({
  id, conversationId: 'a', uri: `flujo://run/a/${id}`, kind: 'text', mimeType: 'text/plain', size: 10, encoding: 'utf8', createdAt: 2, readBy: [],
  producedBy: { source: 'capture', nodeName: 'Work' }, ...facts,
});

describe('Files', () => {
  const price = changedFile('app/page.tsx', { added: 1, removed: 1 });
  const step = (id: number, facts: Partial<FileStep> = {}): FileStep => ({ id, at: id, kind: 'changed', node: 'Work', isBack: false, added: 0, removed: 0, lines: [], ...facts });

  it('lists every file the work changed and what was made, and says when commands may have changed more', async () => {
    await openedAt('files', ({ reads }) => {
      reads.give('files', changesOf([price, changedFile('docs/old.md', { kind: 'deleted', isThere: false })], { isElsewhere: true, goesOn: true }));
      reads.give('resources', { resources: [
        resource('report', { name: 'report.md', mimeType: 'text/markdown', size: 2_000, producedBy: { source: 'capture' } }),
        resource('answer', { name: 'long answer', producedBy: { source: 'tool-result' } }),
        resource('bad', { name: 'A trap', kind: 'link', origin: { uri: 'javascript:alert(1)' }, producedBy: { source: 'mcp-link' } }),
      ] });
    });
    const changed = await waitFor(() => section('Changed files · 2'));
    expect(changed.getByRole('button', { name: 'page.tsx app' })).toBeVisible();
    expect(changed.getByText('1 lines added, 1 lines removed')).toBeInTheDocument();
    expect(changed.getByRole('button', { name: /old\.md.*Deleted · docs/ })).toBeVisible();
    expect(changed.getByText(/^Commands may have changed other files too\./)).toBeVisible();
    expect(changed.getByText('A program is still running and may change more files.')).toBeVisible();
    const made = section('Made for you · 2');
    expect(made.getAllByRole('link')).toHaveLength(1);
    expect(made.getByRole('link', { name: /report\.md/ }).getAttribute('href')).toContain('/a/resources/report/content');
    expect(screen.queryByText('long answer')).toBeNull();
  });

  it('never says that no file was changed when it cannot know', async () => {
    await openedAt('files', ({ reads }) => {
      reads.give('files', changesOf([], { isElsewhere: true }));
      reads.give('resources', { resources: [] });
    });
    const changed = await waitFor(() => section('Changed files · 0'));
    expect(changed.getByText(/^FLUJO saw no changed file/)).toBeVisible();
    expect(screen.queryByText('No file was changed in this chat.')).toBeNull();
  });

  it.each<[string, Partial<FileChanges>, RegExp]>([
    ['everything was taken back', { asBefore: [price] }, /^All files are as they were before\.$/],
    ['it keeps nothing of what the talk names', { isForgotten: true }, /^Files were changed in this chat, but FLUJO keeps nothing about them here/],
    ['there was none', {}, /^No file was changed in this chat\.$/],
  ])('says it in the list when %s', async (_when, facts, words) => {
    await openedAt('files', ({ reads }) => {
      reads.give('files', changesOf([], facts));
      reads.give('resources', { resources: [] });
    });
    expect((await waitFor(() => section('Changed files · 0'))).getByText(words)).toBeVisible();
  });

  it('shows what each step changed in a file, brings it back, and takes that back again', async () => {
    let isBack = false;
    const asked: unknown[] = [];
    await openedAt('files', ({ reads }) => {
      reads.give('resources', { resources: [] });
      reads.give('POST files', (sent: { paths: string[]; calls?: number[] }) => {
        asked.push(sent);
        isBack = !sent.calls;
        return { id: 9, files: [{ path: price.path, shown: price.shown, outcome: 'back' }] };
      });
      reads.give('files', (_sent: unknown, asks: URLSearchParams) => asks.get('path') === price.path
        ? { steps: [
            step(2, { added: 1, removed: 1, lines: [{ kind: 'same', text: 'one', number: 1 }, { kind: 'removed', text: 'two', number: 2 }, { kind: 'added', text: 'three', number: 2 }] }),
            step(1, { kind: 'new', noLines: 'large' }),
          ] }
        : isBack ? changesOf([], { asBefore: [price] }) : changesOf([price]));
    });
    await press(/page\.tsx/);
    const differences = await screen.findByRole('group', { name: 'Differences' });
    expect(differences.textContent).toContain('three');
    expect(within(differences).getByText('Removed:')).toBeInTheDocument();
    expect(screen.getByText('This file is too long to show its differences here.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toContain(`/a/files/content?path=${encodeURIComponent(price.path)}`);

    await press('Undo');
    expect(await screen.findByText('This file is as it was before.')).toBeVisible();
    await press('Redo');
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeVisible();
    expect(asked).toEqual([{ paths: [price.path] }, { calls: [9], paths: [price.path] }]);
  });

  it('names a file outside the project, and says why somebody without the right cannot look at it', async () => {
    const theirs = changedFile('/home/ana/letter.txt', { isOutOfReach: true, canComeBack: false, isThere: false });
    const askedFor: string[] = [];
    await openedAt('files', ({ reads }) => {
      reads.give('resources', { resources: [] });
      reads.give('files', (_sent: unknown, asks: URLSearchParams) => {
        if (asks.has('path')) askedFor.push(asks.get('path')!);
        return changesOf([theirs]);
      });
    });
    await press(/letter\.txt/);
    expect(await screen.findByText(/^This file lies outside the project\. Only somebody who may use the computer/)).toBeVisible();
    expect(screen.queryByText('FLUJO does not keep how it was before.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open' })).toBeNull();
    expect(askedFor).toEqual([]);
  });

  it('says when the person had changed the file since, and where the earlier one lies', async () => {
    const mine = { ...price, isChangedSince: true };
    await openedAt('files', ({ reads }) => {
      reads.give('resources', { resources: [] });
      reads.give('POST files', { id: 9, files: [{ path: mine.path, shown: mine.shown, outcome: 'beside', beside: 'app/page (2026-12-26 14.30).tsx' }] });
      reads.give('files', { ...changesOf([mine]), steps: [] });
    });
    await press(/page\.tsx/);
    expect(await screen.findByText('Changed again since then, not by this work.')).toBeVisible();
    await press('Undo');
    expect(await screen.findByText(/How it was before now lies next to it: app\/page \(2026-12-26 14\.30\)\.tsx/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Redo' })).toBeNull();
  });

  it.each([
    ['an agent with memory', { kind: 'memory', id: 'mia', name: 'Mia' } as const],
    ['a meeting', { kind: 'meeting', id: 'meeting', name: '' } as const],
  ])('does not offer a dead-end way back for %s', async (_name, answerer) => {
    await openedAt('files', ({ server, reads }) => {
      server.changeSetup('a', { ...standInSetup, answerer });
      server.addMessage('a', { id: 'asked', role: 'user', content: 'Make it blue' });
      reads.give('resources', { resources: [] });
      reads.give('files', changesOf([]));
    });
    await waitFor(() => section('Changed files · 0'));
    expect(screen.queryByRole('heading', { name: 'Go back' })).toBeNull();
  });

  it('finds an earlier message of the person to go back to, however long the work behind it is', async () => {
    await openedAt('files', ({ server, reads }) => {
      server.addMessage('a', { id: 'asked', role: 'user', content: 'Make it blue' });
      for (let index = 0; index < 200; index += 1) server.addMessage('a', { id: `step-${index}` });
      reads.give('resources', { resources: [] });
      reads.give('files', changesOf([]));
    });
    const goBack = await waitFor(() => section('Go back'));
    expect(goBack.queryByText('Make it blue')).toBeNull();
    await press('Show earlier messages', goBack);
    await doing();
    expect(goBack.getByText('Make it blue')).toBeVisible();
    expect(goBack.queryByRole('button', { name: 'Show earlier messages' })).toBeNull();
  });

  it('goes back to a message of the person as in the talk, also while the agent works', async () => {
    const chat = await openedAt('files', ({ server, reads }) => {
      server.addMessage('a', { id: 'first', role: 'user', content: 'Make a page like [@Shop](/chat?conversation=other)' });
      server.addMessage('a', { id: 'made', content: 'Here it is' });
      server.addMessage('a', { id: 'asked', role: 'user', content: 'Make it blue' });
      server.startRun('a');
      reads.give('resources', { resources: [] });
      reads.give('files', changesOf([]));
    });
    const goBack = await waitFor(() => section('Go back'));
    await click(goBack.getAllByRole('button', { name: 'Go back to here' })[0]);
    const sheet = within(await screen.findByRole('dialog', { name: 'Go back to here' }));
    await click(sheet.getByRole('button', { name: 'Stop the agent' }));
    await click(await sheet.findByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(goBack.queryByText('Make it blue')).toBeNull());
    expect(goBack.getByText('Make a page like @Shop')).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(chat.page.store.getState().undos.size).toBe(1);
  });
});

describe('Steps', () => {
  it('shows all of the work as a tree with the chats of helpers in it, their time and their cost', async () => {
    const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    const chat = await openedAt('steps', ({ server, reads }) => {
      server.addChat({ id: 'helper', title: 'Pictures', parentConversationId: 'a' });
      server.addMessage('helper', { id: 'h1', role: 'user', content: 'Smaller, please', timestamp: 1_000 });
      server.addMessage('helper', { id: 'h2', role: 'assistant', content: '', timestamp: 2_000, tool_calls: [call('look', 'read_file', { path: 'start.png' })] } as never);
      server.addMessage('helper', { id: 'h3', role: 'tool', tool_call_id: 'look', content: 'a picture', timestamp: 5_000 } as never);
      server.addMessage('a', { id: '1', role: 'user', content: 'Make [@Shop](/flows?flow=shop&workspace=default-workspace) fast', timestamp: 1_000 });
      server.addMessage('a', { id: '2', role: 'assistant', content: '', timestamp: 2_000, tool_calls: [call('sub', 'call_subflow_pictures', { prompt: 'Smaller, please' })] } as never);
      server.addMessage('a', {
        id: '3', role: 'tool', tool_call_id: 'sub', timestamp: 62_000,
        content: JSON.stringify({ success: true, lanes: [{ subflowName: 'Pictures', conversationId: 'helper' }] }),
      } as never);
      reads.give('', { id: 'a', messages: [], usage: { promptTokens: 1_000, completionTokens: 200, totalTokens: 1_200, costUsd: 0.5 } });
      reads.give('', { id: 'helper', messages: [], usage: { promptTokens: 300, completionTokens: 0, totalTokens: 300 } }, 'helper');
    });
    expect(await screen.findByText('1,200 tokens · $0.50')).toBeVisible();
    expect(screen.getByText('Make @Shop fast')).toBeVisible();
    await click(screen.getByText('Asked helper Pictures'));
    expect(await screen.findByText('Read start.png')).toBeVisible();
    expect(await screen.findByText('300 tokens')).toBeVisible();
    await click(screen.getByText('Read start.png'));
    await click(screen.getAllByText('What the tool got and answered')[0]);
    expect(screen.getByLabelText('Answer of the tool', { selector: 'pre' }).textContent).toBe('a picture');
    await press('Read this chat');
    expect(await screen.findByText('Talk of helper')).toBeVisible();
    expect(chat.page.store.getState().openedChat).toBe('a');
  });

  it('keeps the summary of the older messages among the steps after the work is over', async () => {
    await openedAt('steps', ({ server }) => {
      server.addMessage('a', { id: '1', role: 'user', content: 'Go on', timestamp: 1_000 });
      server.addMessage('a', { id: '2', role: 'assistant', content: COMPACTION_SUMMARY_MARKER, contextSummary: { boundaryId: '1' }, timestamp: 2_000 } as never);
      server.addMessage('a', { id: '3', role: 'assistant', content: 'Done', timestamp: 3_000 });
    });
    expect(await screen.findByText('Summarized earlier messages for the AI')).toBeVisible();
  });

  it('keeps all work it has read, whatever the talk lets go of, and goes on with the newest', async () => {
    const chat = await openedAt('steps', ({ server }) => {
      for (let index = 0; index < 600; index += 1) {
        server.addMessage('a', { id: `m${index}`, role: index % 4 ? 'assistant' : 'user', content: `Text ${index}` });
      }
    });
    const work = await waitFor(() => section('All of the work'));
    const asked = () => work.getAllByText(/^Text /).map(({ textContent }) => textContent);
    await waitFor(() => expect(asked()[0]).toBe('Text 596'));
    const before = asked();
    await press('Show earlier work', work);
    await press('Show earlier work', work);
    expect(asked().length).toBeGreaterThan(before.length);
    expect(asked().slice(0, before.length)).toEqual(before);
    const all = asked();
    const { letGo, getState } = chat.page.store;
    const older = getState().chats.get('a')!.pages.slice(0, -1).flatMap(({ messages }) => messages.map(({ id }) => id));
    await doing(() => letGo('a', new Set(older)));
    await doing(() => chat.server.addMessage('a', { id: 'new', role: 'user', content: 'Text new' }));
    expect(asked()).toEqual(['Text new', ...all]);
    await doing(() => { chat.server.forgetWords(); chat.server.breakStreams(); });
    await doing(() => chat.server.addMessage('a', { id: 'newer', role: 'user', content: 'Text newer' }));
    await act(async () => { await jest.advanceTimersByTimeAsync(aWhile); });
    expect(asked()).toEqual(['Text newer', 'Text new', ...all]);
  });

  it('says why earlier work does not come yet, and shows it when it comes', async () => {
    const chat = await openedAt('steps', ({ server }) => {
      for (let index = 0; index < 200; index += 1) {
        server.addMessage('a', { id: `m${index}`, role: index % 4 ? 'assistant' : 'user', content: `Text ${index}` });
      }
    });
    const work = await waitFor(() => section('All of the work'));
    const shown = work.getAllByText(/^Text /).length;
    chat.network.refuseNext('messages', 503, 'Restarting');
    await press('Show earlier work', work);
    expect(work.getByRole('alert').textContent).toContain('This could not be loaded yet. FLUJO keeps trying.');
    await act(async () => { await jest.advanceTimersByTimeAsync(aWhile); });
    expect(work.queryByRole('alert')).toBeNull();
    expect(work.getAllByText(/^Text /).length).toBeGreaterThan(shown);
  });

  it('shows the path through an agent, but not for a chat with an AI', async () => {
    const agent = { kind: 'agent', id: 'web', name: 'Web pages' } as const;
    const chat = await openedAt('steps', ({ server }) => {
      server.changeSetup('a', { ...server.openChat('a', {}).setup, answerer: agent });
      server.addMessage('a', { id: '1', role: 'assistant', content: 'Done', processNodeId: 'work' });
    });
    expect(await screen.findByText('Path of web: work')).toBeVisible();
    await doing(() => chat.server.startRun('a'));
    await says(chat, { type: 'node:enter', node: { nodeId: 'check' } });
    expect(screen.getByText('Path of web: work, now check')).toBeVisible();
  });
});

describe('AI', () => {
  it('says who answers, what was used and what each request was, and reads on when one more is made', async () => {
    const request = (id: string, facts: object = {}) => ({
      id, conversationId: 'a', node: { nodeId: 'work', nodeName: 'Work' }, modelId: 'm', modelName: `AI ${id}`, timestamp: 1_000,
      outcome: 'completed', attempt: 1, canonicalMessageCount: 3, wireMessageCount: 3, mediaCount: 0, archiveVersion: 2, ...facts,
    });
    const turns = [request('one'), request('two', { outcome: 'error', attempt: 2, timestamp: 2_000 })];
    const chat = await openedAt('ai', ({ reads }) => {
      reads.give('', { id: 'a', messages: [], usage: {
        promptTokens: 900, completionTokens: 100, totalTokens: 1_000,
        byNode: { work: { promptTokens: 700, completionTokens: 50, totalTokens: 750, cacheReadTokens: 100 }, plan: { promptTokens: 200, completionTokens: 50, totalTokens: 250 } },
      }, contextInfo: { totalTokens: 50_000, contextWindow: 200_000 } });
      reads.give('model-turns', () => ({ conversationId: 'a', turns }));
    });
    expect(await screen.findByText('This AI is chosen for the chat.')).toBeVisible();
    expect(await screen.findByText('The AI has 50,000 of 200,000 tokens in view (25%)')).toBeVisible();
    const requests = await waitFor(() => section('Requests · 2'));
    const steps = within(screen.getByRole('table', { name: 'By step' })).getAllByRole('row');
    expect(steps.map(row => [...row.children].map(cell => cell.textContent))).toEqual([
      ['Step', 'In', 'Out', 'From memory'], ['Work', '600', '50', '100'], ['Work', '200', '50', '0'],
    ]);
    expect(requests.getAllByRole('listitem')[0].textContent).toMatch(/AI two.*attempt 2/);
    await says(chat, { type: 'model:dispatch', node: { nodeId: 'work' }, turn: request('three', { outcome: 'running', timestamp: 3_000 }) });
    expect(section('Requests · 3').getAllByRole('listitem')[0].textContent).toMatch(/Working.*AI three/);
    await says(chat, { type: 'model:dispatch-result', node: { nodeId: 'work' }, dispatchId: 'three', outcome: 'completed' });
    expect(section('Requests · 3').getAllByRole('listitem')[0].textContent).toMatch(/Done.*AI three/);
    expect(chat.reads.count('/model-turns')).toBe(1);
    expect(chat.reads.asked.filter(asked => asked === 'GET /v1/chat/conversations/a')).toHaveLength(1);
  });

  it('shows in an opened request when its answer has come', async () => {
    const entry = {
      id: 'one', conversationId: 'a', node: { nodeId: 'work', nodeName: 'Work' }, modelId: 'm', modelName: 'AI one', timestamp: 1_000,
      outcome: 'running', attempt: 1, canonicalMessageCount: 1, wireMessageCount: 1, mediaCount: 0, archiveVersion: 2,
    };
    const chat = await openedAt('ai', ({ reads }) => {
      reads.give('', { id: 'a', messages: [] });
      reads.give('model-turns', { conversationId: 'a', turns: [entry] });
    });
    jest.spyOn(chatService, 'getModelTurnInspection').mockResolvedValue({ entry, media: [], source: {} } as unknown as ModelTurnInspection);
    await press(/AI one/);
    expect(await screen.findByText(/^Waiting for the answer/)).toBeVisible();
    await says(chat, { type: 'model:dispatch-result', node: { nodeId: 'work' }, dispatchId: 'one', outcome: 'completed' });
    expect(screen.getByText(/^Answered/)).toBeVisible();
  });

  it.each([['the last message that was sent', 'm11'], ['the end of the chat, when that message is gone', 'gone']])('reads what the AI answered long ago, from %s', async (_name, lastSent) => {
    const entry = {
      id: 'one', conversationId: 'a', node: { nodeId: 'work', nodeName: 'Work' }, modelId: 'm', modelName: 'AI one', timestamp: 1_011.5,
      outcome: 'completed', attempt: 1, canonicalMessageCount: 1, wireMessageCount: 1, mediaCount: 0, archiveVersion: 2,
    };
    jest.spyOn(chatService, 'getModelTurnInspection').mockResolvedValue(
      { entry, media: [], source: {}, canonical: { items: () => [{ id: 'm10' }, { id: lastSent }] } } as unknown as ModelTurnInspection,
    );
    await openedAt('ai', ({ server, reads }) => {
      for (let index = 0; index < 600; index += 1) {
        server.addMessage('a', { id: `m${index}`, role: index % 4 ? 'assistant' : 'user', content: `Text ${index}`, processNodeId: 'work', timestamp: 1_000 + index });
      }
      reads.give('', { id: 'a', messages: [] });
      reads.give('model-turns', { conversationId: 'a', turns: [entry] });
    });
    await press(/AI one/);
    const answered = await waitFor(() => section('What the AI answered'));
    expect(await answered.findByText('Text 13')).toBeVisible();
  });

  it('reads only what is new while no answer is there, and shows it when it comes', async () => {
    const entry = {
      id: 'one', conversationId: 'a', node: { nodeId: 'gone', nodeName: 'Gone' }, modelId: 'm', modelName: 'AI one', timestamp: 1_011.5,
      outcome: 'completed', attempt: 1, canonicalMessageCount: 1, wireMessageCount: 1, mediaCount: 0, archiveVersion: 2,
    };
    jest.spyOn(chatService, 'getModelTurnInspection').mockResolvedValue(
      { entry, media: [], source: {}, canonical: { items: () => [{ id: 'm11' }] } } as unknown as ModelTurnInspection,
    );
    const chat = await openedAt('ai', ({ server, reads }) => {
      for (let index = 0; index < 600; index += 1) {
        server.addMessage('a', { id: `m${index}`, role: index % 4 ? 'assistant' : 'user', content: `Text ${index}`, processNodeId: 'work', timestamp: 1_000 + index });
      }
      reads.give('', { id: 'a', messages: [] });
      reads.give('model-turns', { conversationId: 'a', turns: [entry] });
    });
    await press(/AI one/);
    await waitFor(() => expect(screen.queryByText('What the AI answered')).toBeNull());
    const before = chat.network.count('messages');
    expect(before).toBeGreaterThan(2);
    await doing(() => chat.server.addMessage('a', { id: 'other', role: 'assistant', content: 'Another step', processNodeId: 'work', timestamp: 2_000 }));
    expect(chat.network.count('messages')).toBe(before + 1);
    await doing(() => chat.server.addMessage('a', { id: 'late', role: 'assistant', content: 'The late answer', processNodeId: 'gone', timestamp: 2_001 }));
    const answered = await waitFor(() => section('What the AI answered'));
    expect(await answered.findByText('The late answer')).toBeVisible();
  });
});

describe('Step by step', () => {
  const request = (id: string, nodeName: string, timestamp: number) => ({
    id, conversationId: 'a', node: { nodeId: nodeName, nodeName }, modelId: 'm', modelName: 'An AI', timestamp,
    outcome: 'completed', attempt: 1, canonicalMessageCount: 1, wireMessageCount: 1, mediaCount: 0, archiveVersion: 2,
  });

  it('asks for a pause, says that it comes, and shows what comes next, what the AI gets and what the steps before got', async () => {
    let state: object = { status: 'completed', breakpoints: [], debugState: {} };
    const chat = await openedAt('steps', ({ server, reads }) => {
      server.addMessage('a', { id: 'asks', role: 'user', content: 'Write them', timestamp: 5_000 });
      reads.give('debug/state', () => state);
      reads.give('POST debug/attach', () => { state = { ...state, debugState: { debugPauseRequested: true } }; return { paused: false }; });
      reads.give('model-turns', { conversationId: 'a', turns: [request('old', 'Long ago', 1), request('one', 'Write the notes', 9e15)] });
    });
    await press('Pause at my next message');
    expect(await screen.findByText('When you send your next message, the work stops before its first step.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Do not pause' })).toBeEnabled();
    const regions = () => screen.getAllByRole('region').map(region => region.getAttribute('aria-label') ?? document.getElementById(region.getAttribute('aria-labelledby') ?? '')?.textContent);
    const inTheirPlaces = regions();
    expect(inTheirPlaces.indexOf('Step by step')).toBeLessThan(inTheirPlaces.indexOf('All of the work'));
    state = { status: 'paused_debug', breakpoints: [], debugState: { debugBoundary: {
      operation: 'node', phase: 'before', nodeId: 'check',
      modelInput: { systemMessage: { content: 'Check the notes.' }, wireMessages: [{ id: 's', role: 'system', content: 'Check the notes.' }, { id: 'm', role: 'user', content: 'These are the notes' }, { id: 'c', role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'files__read_file', arguments: '{"path":"notes.md"}' } }] }] },
    } } };
    await doing(() => chat.server.startRun('a'));
    await says(chat, { type: 'run:paused', reason: 'debug', held: { does: 'begins', step: 'Check them' } });
    expect(await screen.findByText('Next: “Claude”')).toBeVisible();
    const steps = section('Step by step');
    await click(steps.getByText('What the AI gets next · 3 messages'));
    expect(steps.getByText('These are the notes')).toBeVisible();
    expect(steps.getByText('Read notes.md')).toBeVisible();
    expect(steps.getByRole('button', { name: /Write the notes.*What the AI got and what it answered/ })).toBeVisible();
    expect(steps.queryByText(/Long ago/)).toBeNull();
    chat.server.finishRun('a');
    state = { status: 'completed', breakpoints: [], debugState: {} };
    expect(await screen.findByRole('button', { name: 'Pause at my next message' })).toBeVisible();
  });
});

describe('a part that gets no answer', () => {
  it('says so, keeps trying, and shows the answer as soon as it comes', async () => {
    let isThere = false;
    const chat = chatWithDetails();
    chat.reads.give('files', changesOf([]));
    chat.reads.give('resources', () => {
      if (!isThere) throw new Error('No connection');
      return { resources: [] };
    });
    const page = await chat.show();
    await act(async () => {
      page.details().open({ part: 'files' });
      await jest.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByRole('alert').textContent).toContain('This could not be loaded yet. FLUJO keeps trying.');
    isThere = true;
    await act(async () => { await jest.advanceTimersByTimeAsync(aWhile); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('No file was changed in this chat.')).toBeVisible();
  });
});
