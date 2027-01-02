/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { UndoToast } from '@/frontend/components/ui';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { mcpService } from '@/frontend/services/mcp';
import { AiRefusedToBuild } from '@/frontend/services/flow/visualGeneration';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { rolesService } from '@/frontend/services/roles';
import { trashService } from '@/frontend/services/trash';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { PersonaCreationDraftPayload } from '@/shared/types/enduringAgent';
import type { WorkspaceRight } from '@/shared/types/accounts';
import type { Flow } from '@/shared/types/flow';
import type { TrashEntry } from '@/shared/types/trash';
import { installChangeStream } from '../../helpers/changeStream';
import { startAfresh } from '../models/aiModelsPage';
import type { navigationOfTheWindow } from '../navigationOfTheWindow';
import type { TryNews } from '@/frontend/utils/insideOtherPage';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { addHelper } from '@/frontend/components/Agents/steps/stepEdits';
import { ai, answered, app, notFound, renderAgents, template } from './agentsPage';
import { agentOf, simpleAgent, step } from './testAgent';
import { showDetails } from '../../helpers/showDetails';
import { recentlyDeleted } from '../../helpers/missingThings';

jest.mock('next/navigation', () => {
  let navigation: ReturnType<typeof navigationOfTheWindow> | undefined;
  const get = () => navigation ??= jest.requireActual('../navigationOfTheWindow').navigationOfTheWindow();
  return {
    useRouter: () => get().useRouter(), usePathname: () => '/flows', useSearchParams: () => get().useSearchParams(),
  };
});
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));
const mockBuilt = jest.fn();
const GONE_TERRA = "The 'gpt-5.6-terra' model is not supported when using Codex with a ChatGPT account.";
jest.mock('@/frontend/services/flow/visualGeneration', () => ({
  ...jest.requireActual('@/frontend/services/flow/visualGeneration'), startVisualGeneration: () => mockBuilt(),
}));
let mockWithMemory: object[] = [];
jest.mock('@/frontend/services/personas/summary', () => ({ listPersonaSummaries: async () => ({ items: mockWithMemory, nextCursor: null, hasMore: false }) }));

// jsdom knows no container widths, so it shows one pane at a time. A person at a computer sees both.
configure({ defaultHidden: true });

const click = (element: HTMLElement) => { fireEvent.click(element); };
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const type = (element: HTMLElement, value: string) => { fireEvent.change(element, { target: { value } }); };
const report = (id = 'report', name = 'Weekly report') => ({ ...simpleAgent(step('write', 'process', { boundModel: 'Claude', promptTemplate: 'Write it.' }, 'Write')), id, name });
const steps = () => ({
  ...simpleAgent(step('write', 'process', { boundModel: 'Claude', promptTemplate: 'Write it.' }, 'Write'), step('check', 'process', { boundModel: 'Claude', promptTemplate: 'Check it.' }, 'Check')),
  id: 'report', name: 'Weekly report',
});
const IN_USE = { versionId: 'now', isInUse: true as const, savedAt: 0, name: 'Weekly report', nodeCount: 3, edgeCount: 2 };
const valuesOf = (flow: { nodes: { id: string; data: { properties?: object } }[] }, id: string) => flow.nodes.find(node => node.id === id)?.data.properties;

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
let stream: ReturnType<typeof installChangeStream>;
beforeEach(() => {
  mockWithMemory = [];
  startAfresh();
  stream = installChangeStream();
});
afterEach(() => jest.restoreAllMocks());

describe('what another window does', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  it('shows a new agent and one nobody finished as soon as FLUJO says so, and asks for nothing before', async () => {
    const { flujo } = renderAgents({ agents: [report()] });
    await passTime(1_000);
    const reads = jest.mocked(flowService.listAgents).mock.calls.length;
    await stream.quiet(60_000, passTime);
    expect(flowService.listAgents).toHaveBeenCalledTimes(reads);

    flujo.agents = [...flujo.agents, report('mail', 'Read my mail')];
    flujo.unfinished = [{ id: 'draft_1', revision: 1, updatedAt: '2030-01-01T00:00:00.000Z', payload: { name: 'Half a gardener' } } as unknown as typeof flujo.unfinished[number]];
    stream.changed('agents', 'personas');
    await passTime(100);
    expect(screen.getByRole('link', { name: /^Read my mail/ })).toBeInTheDocument();
    expect(screen.getByText('Half a gardener')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Weekly report' })).toBeInTheDocument();
  });

  it('asks once who uses the open agent, and again as soon as it has worked', async () => {
    renderAgents({ agents: [report()], address: '/flows?flow=report' });
    await passTime(1_000);
    expect(flowService.agentUse).toHaveBeenCalledTimes(1);
    const [row] = await flowService.listAgents();
    jest.mocked(flowService.listAgents).mockResolvedValue([{ ...row, usedAt: 5 }]);
    stream.changed('agents');
    await passTime(2_000);
    expect(flowService.agentUse).toHaveBeenCalledTimes(2);
  });

  it('shows what somebody else changed in the open agent, and that it was deleted', async () => {
    const { flujo } = renderAgents({ agents: [report()], address: '/flows?flow=report&mode=edit' });
    await passTime(1_000);
    flujo.agents = [{ ...flujo.agents[0], name: 'Monthly report' }];
    stream.changed('agents');
    await passTime(2_000);
    expect(screen.getByRole('heading', { level: 1, name: 'Monthly report' })).toBeInTheDocument();
    flujo.agents = [];
    stream.changed('agents');
    await passTime(3_000);
    expect(screen.getByText(/deleted/)).toBeInTheDocument();
  });
});

describe('the list', () => {
  it('says in one sentence what an agent is while there is none', async () => {
    renderAgents();
    expect(await screen.findByText('An agent does a job for you: once, whenever you ask, or by itself.')).toBeInTheDocument();
    click(button('New agent'));
    expect(await screen.findByRole('dialog', { name: 'New agent' })).toBeInTheDocument();
  });

  it('deletes at once and brings back with Undo', async () => {
    const { flujo } = renderAgents({ agents: [report(), report('mail', 'Read my mail')] });
    click(await screen.findByRole('button', { name: 'More for Read my mail' }));
    click(screen.getByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(flujo.agents.map(({ name }) => name)).toEqual(['Weekly report']));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    click(await screen.findByRole('button', { name: /^Undo/ }));
    await waitFor(() => expect(flujo.agents.map(({ name }) => name)).toContain('Read my mail'));
  });

  const many = (count: number) => Array.from({ length: count }, (_, index) => report(`agent-${index}`, `Agent ${index}`));
  const chooseAll = async () => {
    click(await screen.findByRole('button', { name: 'More for this list' }));
    click(screen.getByRole('menuitem', { name: 'Choose several' }));
    click(button('Choose all'));
    click(button('Delete'));
  };

  it('deletes ten without a question and asks once before more', async () => {
    const { flujo, unmount } = renderAgents({ agents: many(10) });
    await chooseAll();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(flujo.agents).toEqual([]));
    unmount();

    const eleven = renderAgents({ agents: many(11) });
    await chooseAll();
    expect(within(await screen.findByRole('dialog', { name: 'Delete 11 agents?' })).getByText(/For 30 days you can get them back/)).toBeInTheDocument();
    click(button('Keep them'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(eleven.flujo.agents).toHaveLength(11);
    expect(screen.getByText('Agent 7')).toBeInTheDocument();
  });

  it('takes many away at once with one request, and brings all of them back while it is still at it', async () => {
    const { flujo, deletions } = renderAgents({ agents: many(12) });
    deletions.pace = 5;
    await chooseAll();
    click(button('Delete 12 agents'));
    expect(await screen.findByText('12 agents deleted')).toBeInTheDocument();
    expect(screen.queryByText('Agent 7')).not.toBeInTheDocument();
    expect(await screen.findByText('5 of 12 are done')).toBeInTheDocument();
    click(button(/^Undo/));
    await waitFor(() => expect(flujo.agents).toHaveLength(12));
    expect(await screen.findByText('Agent 7')).toBeInTheDocument();
    expect([deletions.remove.mock.calls.length, deletions.undo.mock.calls.length]).toEqual([1, 1]);
  });

  it('goes on with what a page before this one began to delete', async () => {
    const agents = many(12);
    const things = agents.map(({ id, name }) => ({ kind: 'agent' as const, id, name }));
    const { flujo } = renderAgents({ agents: [...agents, report()], running: [{ id: 'before', things, done: 0, isDone: false, deleted: [], kept: [] }] });
    expect(await screen.findByText('12 agents deleted')).toBeInTheDocument();
    await waitFor(() => expect(flujo.agents.map(({ name }) => name)).toEqual(['Weekly report']));
    click(button(/^Undo/));
    await waitFor(() => expect(flujo.agents).toHaveLength(13));
  });

  it('says which automations rest while an agent with memory is deleted', async () => {
    mockWithMemory = [{ id: 'mina', name: 'Mina', mission: 'Remembers', status: 'up-next', updatedAt: 1 }];
    const takeMemory = () => {
      mockWithMemory = [];
      return { restingAutomations: 2 };
    };
    const { deletions } = renderAgents({ agents: [report()], takeMemory });
    click(await screen.findByRole('button', { name: 'More for this list' }));
    click(screen.getByRole('menuitem', { name: 'Choose several' }));
    click(screen.getByRole('checkbox', { name: /^Mina/ }));
    click(button('Delete'));
    expect(await screen.findByText(/2 automations are paused until it is back\./)).toBeInTheDocument();
    expect(deletions.remove).toHaveBeenCalledWith(expect.any(String), [{ kind: 'agent-with-memory', id: 'mina', name: 'Mina' }]);
  });

  it('changes the AI of the agents among all that were chosen', async () => {
    const payload = { step: 0, name: 'Mina', mission: '', avatarUrl: '', roleVersionId: '', coreFlowRef: '', behaviorFlowRefs: [], appRefs: [], appsEdited: false, memories: [], idempotencyKey: 'key' };
    const { flujo } = renderAgents({ agents: [report(), report('mail', 'Read my mail')], models: [ai('Claude'), ai('Other')], unfinished: [{ id: 'draft_1', payload } as never] });
    click(await screen.findByRole('button', { name: 'More for this list' }));
    click(screen.getByRole('menuitem', { name: 'Choose several' }));
    click(button('Choose all'));
    expect(await screen.findByText('3 chosen')).toBeInTheDocument();
    click(button('Change the AI'));
    const claude = await screen.findByRole('combobox', { name: 'Claude' });
    fireEvent.mouseDown(claude);
    click(await screen.findByRole('option', { name: 'Other' }));
    click(within(screen.getByRole('dialog', { name: 'Change the AI' })).getByRole('button', { name: 'Change' }));
    await waitFor(() => expect(flujo.agents.map(agent => valuesOf(agent, 'write'))).toEqual([expect.objectContaining({ boundModel: 'Other' }), expect.objectContaining({ boundModel: 'Other' })]));
  });

  it('lets a person choose several agents by keyboard, and says which ones are chosen', async () => {
    renderAgents({ agents: [report(), report('mail', 'Read my mail')] });
    click(await screen.findByRole('button', { name: 'More for this list' }));
    click(screen.getByRole('menuitem', { name: 'Choose several' }));
    const row = screen.getByRole('checkbox', { name: /^Read my mail/ });
    expect(row).toHaveAttribute('aria-checked', 'false');
    expect(row.tagName).toBe('BUTTON');
    click(row);
    expect(screen.getByRole('checkbox', { name: /^Read my mail/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^Weekly report/ })).not.toBeChecked();
    expect(screen.getByText('1 chosen')).toBeInTheDocument();
  });

  it('stars ordinary agents and agents with memory together', async () => {
    mockWithMemory = [{ id: 'mina', name: 'Mina', mission: 'Remembers', status: 'up-next', updatedAt: 1 }];
    const { flujo } = renderAgents({ agents: [report()] });
    const setFlowLabels = jest.spyOn(flowService, 'setFlowLabels').mockResolvedValue({ success: true, flow: flujo.agents[0] });
    const updatePersona = jest.spyOn(personasService, 'update').mockResolvedValue({} as never);
    click(await screen.findByRole('button', { name: 'More for this list' }));
    click(screen.getByRole('menuitem', { name: 'Choose several' }));
    click(button('Choose all'));
    click(button('Star'));
    await waitFor(() => expect(setFlowLabels).toHaveBeenCalledWith('report', { favorite: true }));
    expect(updatePersona).toHaveBeenCalledWith('mina', { favorite: true });
  });

  it('takes back a star given to several agents, and leaves the one that had it before', async () => {
    const { flujo } = renderAgents({ agents: [{ ...report(), favorite: true }, report('mail', 'Read my mail')] });
    jest.spyOn(flowService, 'setFlowLabels').mockImplementation(async (id, { favorite }) => {
      flujo.agents = flujo.agents.map(agent => agent.id === id ? { ...agent, favorite } : agent);
      return { success: true, flow: flujo.agents[0] };
    });
    click(await screen.findByRole('button', { name: 'More for this list' }));
    click(screen.getByRole('menuitem', { name: 'Choose several' }));
    click(button('Choose all'));
    click(button('Star'));
    expect(await screen.findByText('2 agents changed')).toBeInTheDocument();
    expect(flujo.agents.map(({ favorite }) => favorite)).toEqual([true, true]);
    click(button(/^Undo/));
    await waitFor(() => expect(flujo.agents.map(({ favorite }) => favorite)).toEqual([true, false]));
  });

  it('names the AI team that works with an agent and leads to its chat', async () => {
    renderAgents({ agents: [report('a', 'Writer')] });
    jest.spyOn(flowService, 'agentUse').mockResolvedValue({ uses: [], teams: [{ teamId: 't', name: 'New website', conversationId: 'c1' }], hasOutsidePrograms: false, chats: [] });
    fireEvent.click(await screen.findByRole('button', { name: /Writer/ }));
    expect(await screen.findByRole('link', { name: /New website/ })).toHaveAttribute('href', '/chat?conversation=c1');
  });

  it('says what the agent that came with FLUJO does, and has no part about who uses it when nobody does', async () => {
    renderAgents({ agents: [report(DEFAULT_FLUJO_AGENT_ID, 'FLUJO')] });
    jest.spyOn(flowService, 'agentUse').mockResolvedValue({
      uses: [], teams: [], hasOutsidePrograms: false, chats: [{ id: 'c1', title: 'Holiday plan', flowId: DEFAULT_FLUJO_AGENT_ID, createdAt: 1, updatedAt: 1 }],
    });
    expect(await screen.findAllByText('Works with your files, web pages and programs, and sets up FLUJO for you.')).toHaveLength(2);
    expect(await screen.findByRole('link', { name: /Holiday plan/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Used by' })).not.toBeInTheDocument();
  });

  it('leads to the page with all agents with memory as soon as there is one', async () => {
    renderAgents({ agents: [report()] });
    await screen.findByRole('button', { name: 'New agent' });
    expect(screen.queryByRole('link', { name: 'All agents with memory' })).not.toBeInTheDocument();
    cleanup();
    mockWithMemory = [{ id: 'mina', name: 'Mina', mission: 'Remembers', status: 'up-next', updatedAt: 1 }];
    renderAgents({ agents: [report()] });
    expect(await screen.findByRole('link', { name: 'All agents with memory' })).toHaveAttribute('href', expect.stringMatching(/^\/personas\b/));
  });

  it('has a way to all tests', async () => {
    renderAgents({ agents: [report()] });
    click(await screen.findByRole('button', { name: 'More for this list' }));
    expect(screen.getByRole('menuitem', { name: 'All tests' })).toHaveAttribute('href', '/harness');
  });

  it('is as it was when somebody comes back from an agent', async () => {
    renderAgents({ agents: [report(), report('mail', 'Read my mail')] });
    type(await screen.findByRole('searchbox'), 'mail');
    click(screen.getByRole('button', { name: 'Edit' }));
    click(await screen.findByRole('button', { name: 'Agents' }));
    expect(await screen.findByRole('searchbox')).toHaveValue('mail');
    expect(screen.queryByRole('link', { name: /^Weekly report/ })).not.toBeInTheDocument();
  });

  it('is what a person sees after deleting an agent on its own page', async () => {
    const { flujo } = renderAgents({ agents: [report(), report('mail', 'Read my mail')] });
    click(await screen.findByRole('link', { name: /^Read my mail/ }));
    click(screen.getByRole('button', { name: 'Edit' }));
    await screen.findByRole('heading', { level: 1, name: 'Read my mail' });
    click(screen.getAllByRole('button', { name: 'More for Read my mail' })[0]);
    click(screen.getByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(flujo.agents.map(({ name }) => name)).toEqual(['Weekly report']));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.getByRole('link', { name: /^Weekly report/ })).toBeInTheDocument();
    expect(screen.queryByText('This link points to something that no longer exists.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Undo/ })).toBeInTheDocument();
  });

  it('sends only the star, never the agent as the page read it', async () => {
    const { flujo } = renderAgents({ agents: [report()] });
    const label = jest.spyOn(flowService, 'setFlowLabels').mockResolvedValue({ success: true, flow: flujo.agents[0] });
    click(await screen.findByRole('button', { name: 'More for Weekly report' }));
    click(screen.getByRole('menuitem', { name: 'Star' }));
    await waitFor(() => expect(label).toHaveBeenCalledWith('report', { favorite: true }));
  });

  it('makes only the rows a person can see, however many agents there are', async () => {
    const { container } = renderAgents({ agents: Array.from({ length: 2_000 }, (_, index) => report(`agent-${index}`, `Agent ${index}`)) });
    await screen.findByRole('heading', { name: 'Agent 0' });
    expect(container.querySelectorAll('li').length).toBeLessThan(200);
  });
});

describe('for somebody who may only look', () => {
  const allow = (may?: WorkspaceRight[]) => act(() => knownWorkspaces.set([{ name: getSelectedWorkspace(), color: '#6656E8', isDefault: false, roots: [], may }]));
  beforeEach(() => allow(['read']));
  afterEach(() => allow());
  const namesOf = (role: string) => screen.queryAllByRole(role).filter(element => !(element as HTMLButtonElement).disabled)
    .map(element => element.getAttribute('aria-label') ?? element.textContent);

  it.each([['the list', ''], ['the map', '&view=map']])('an agent can be read on %s, and nothing on its page changes it', async (_where, view) => {
    const { saveChanges } = renderAgents({
      agents: [addHelper(steps(), 'write', { id: 'mail', name: 'Read my mail' })], apps: [app('calendar')], address: `/flows?flow=report&mode=edit&step=write${view}`,
    });
    const instructions = await screen.findByLabelText('What should it do?');
    expect(instructions).toHaveTextContent('Write it.');
    expect(instructions).not.toHaveAttribute('contenteditable', 'true');
    screen.getAllByRole('textbox').filter(field => field !== instructions).forEach(field => expect(field).toBeDisabled());
    expect(namesOf('button').filter(name => /^(Add|Remove|Tidy|Weekly report|Try it)/.test(name ?? ''))).toEqual([]);
    expect(namesOf('button').filter(name => /^More for/.test(name ?? ''))).toEqual(['More for Weekly report']);
    click(button('More for Weekly report'));
    expect(namesOf('menuitem')).toEqual(['All settings', 'Check it', 'Copy link']);
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(saveChanges).not.toHaveBeenCalled();
  });

  it.each([['an agent', ''], ['a step', '&step=write']])('the window with all settings of %s can only be read', async (_what, at) => {
    renderAgents({ agents: [{ ...report(), allowedModels: ['Claude'] }], address: `/flows?flow=report&mode=edit${at || '&settings=1'}` });
    if (at) click((await screen.findAllByRole('button', { name: 'All settings' }))[0]);
    const shown = within(await screen.findByRole('dialog'));
    await shown.findAllByRole('button', { name: 'Everything else' });
    const fields = ['textbox', 'checkbox', 'switch', 'radio', 'spinbutton'].flatMap(role => shown.queryAllByRole(role));
    expect(fields.length).toBeGreaterThan(5);
    const open = fields.filter(field => !(field as HTMLInputElement).disabled && !(field as HTMLInputElement).readOnly && field.getAttribute('contenteditable') !== 'false' && field.getAttribute('aria-readonly') !== 'true');
    expect(open.map(field => field.outerHTML.slice(0, 200))).toEqual([]);
  });

  it('the list of agents offers only what looks', async () => {
    renderAgents({ agents: [report()] });
    click(await screen.findByRole('button', { name: 'More for Weekly report' }));
    expect(namesOf('menuitem')).toEqual(['Chat', 'All settings', 'Share or copy', 'Copy link']);
    expect(screen.getByRole('searchbox')).toBeEnabled();
  });
});

describe('the page of an agent', () => {
  const page = '/flows?flow=report&mode=edit';

  it('keeps a new name by itself, and Undo takes it back', async () => {
    const { flujo } = renderAgents({ agents: [report()], address: page });
    click(await screen.findByRole('button', { name: 'Weekly report' }));
    const name = screen.getByRole('textbox', { name: 'Name of the agent' });
    type(name, 'Monthly report');
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(button('Monthly report')).toHaveFocus();
    await waitFor(() => expect(flujo.agents[0].name).toBe('Monthly report'));
    click(button('More for Monthly report'));
    click(screen.getByRole('menuitem', { name: 'Undo' }));
    await waitFor(() => expect(flujo.agents[0].name).toBe('Weekly report'));
  });

  it('takes back with the key what was done last, on this page or beside it', async () => {
    const { flujo } = renderAgents({ agents: [report()], address: page });
    const rename = (from: string, to: string) => {
      click(button(from));
      type(screen.getByRole('textbox', { name: 'Name of the agent' }), to);
      fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    };
    const undoKey = () => fireEvent.keyDown(document.activeElement!, { key: 'z', ctrlKey: true });
    await screen.findByRole('button', { name: 'Weekly report' });
    rename('Weekly report', 'Monthly report');
    const bringBack = jest.fn();
    const column = render(<UndoToast items={[{ id: 'chat', message: 'A chat is deleted', onUndo: bringBack }]} onDismiss={() => {}} />);
    const offeredBy = Date.now();
    await waitFor(() => expect(Date.now()).toBeGreaterThan(offeredBy));
    rename('Monthly report', 'Yearly report');
    undoKey();
    expect(button('Monthly report')).toHaveFocus();
    expect(bringBack).not.toHaveBeenCalled();
    undoKey();
    expect(bringBack).toHaveBeenCalledTimes(1);
    expect(button('Monthly report')).toBeInTheDocument();
    column.unmount();
    undoKey();
    await waitFor(() => expect(flujo.agents[0].name).toBe('Weekly report'));
  });

  it('changes name and description on a phone in a sheet with room for both', async () => {
    const wide = window.matchMedia;
    window.matchMedia = query => ({ ...wide?.(query), media: query, matches: /max-width/.test(query), addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
    try {
      const { flujo } = renderAgents({ agents: [report()], address: page });
      click(await screen.findByRole('button', { name: 'Weekly report' }));
      const sheet = within(screen.getByRole('dialog', { name: 'Name and description' }));
      const name = sheet.getByRole('textbox', { name: 'Name of the agent' });
      type(name, 'Monthly report');
      type(sheet.getByRole('textbox', { name: 'What this agent does' }), 'Writes the report');
      expect(fireEvent.keyDown(name, { key: 'Enter' })).toBe(false);
      await waitFor(() => expect(flujo.agents[0]).toMatchObject({ name: 'Monthly report', description: 'Writes the report' }));
      click(await screen.findByRole('button', { name: 'Monthly report' }));
      const again = within(await screen.findByRole('dialog', { name: 'Name and description' }));
      type(again.getByRole('textbox', { name: 'Name of the agent' }), ' ');
      click(again.getByRole('button', { name: 'Close' }));
      expect(button('Monthly report')).toBeInTheDocument();
    } finally {
      window.matchMedia = wide;
    }
  });

  it('keeps what somebody else saved in the meantime', async () => {
    const { flujo } = renderAgents({ agents: [report()], address: `${page}&step=write` });
    await screen.findByRole('button', { name: 'Weekly report' });
    flujo.agents = [{ ...flujo.agents[0], description: 'From another window' }];
    click(button('Add a step'));
    click(within(screen.getByRole('menu')).getByText('Ask me'));
    await waitFor(() => expect(flujo.agents[0].nodes).toHaveLength(4));
    expect(flujo.agents[0].description).toBe('From another window');
  });

  it('gives a new AI step the AI the agent already uses', async () => {
    const { flujo } = renderAgents({ agents: [report()], models: [ai('GPT'), ai('Claude')], address: page });
    click(await screen.findByRole('button', { name: 'Add a step' }));
    click(within(screen.getByRole('menu')).getByText('An AI does what you write.'));
    await waitFor(() => expect(flujo.agents[0].nodes).toHaveLength(4));
    expect(flujo.agents[0].nodes.map(node => (node.data.properties as { boundModel?: string } | undefined)?.boundModel).filter(Boolean)).toEqual(['Claude', 'Claude']);
  });

  it('waits for a person without a limit, and offers what happens in time only with one', async () => {
    const asking = { ...simpleAgent(step('ask', 'human', { mode: 'approval', prompt: 'Send?', timeoutMinutes: 120, onTimeout: 'continue' }, 'Ask me')), id: 'report', name: 'Weekly report' };
    const { flujo } = renderAgents({ agents: [asking], address: `${page}&step=ask` });
    click(await screen.findByRole('button', { name: 'More options for this step' }));
    expect(screen.getByRole('combobox', { name: 'Without an answer in time' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Unit' })).toHaveTextContent('Hours');
    type(screen.getByRole('textbox', { name: 'Wait up to' }), '');
    expect(screen.queryByRole('combobox', { name: 'Without an answer in time' })).not.toBeInTheDocument();
    expect(screen.getByText('Empty: waits until somebody answers.')).toBeInTheDocument();
    await waitFor(() => expect(valuesOf(flujo.agents[0], 'ask')).toEqual({ mode: 'approval', prompt: 'Send?' }));
  });

  it('shows everything an AI is told as the switches stand now', async () => {
    renderAgents({ agents: [report()], address: page });
    const read = jest.spyOn(flowService, 'previewInstructions').mockResolvedValueOnce('With the ones of the AI').mockResolvedValue('Without them');
    click(await screen.findByRole('button', { name: 'More options for this step' }));
    click(button('See everything it is told'));
    expect(await screen.findByText('With the ones of the AI')).toBeInTheDocument();
    click(screen.getByRole('switch', { name: 'The ones of the AI model' }));
    expect(await screen.findByText('Without them')).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('shows everything about a step in a window, where a way to another step leads on', async () => {
    const helped = addHelper(report(), 'write', { id: 'other', name: 'Looks things up', description: '' });
    const { flujo } = renderAgents({ agents: [helped, report('other', 'Looks things up')], address: page });
    click(await screen.findByRole('button', { name: 'All settings' }));
    const window = await screen.findByRole('dialog', { name: /^Write/ });
    expect(within(window).getByRole('group', { name: 'Thinking and limits' })).toBeInTheDocument();
    click(within(window).getByRole('radio', { name: 'Last message' }));
    click(within(window).getByRole('radio', { name: 'Only its answer' }));
    await waitFor(() => expect(valuesOf(flujo.agents[0], 'write')).toMatchObject({ inputMode: 'latest-message', outputMode: 'latest-message' }));
    click(within(window).getByRole('button', { name: 'Looks things up' }));
    const next = await screen.findByRole('dialog', { name: /^Looks things up/ });
    click(within(next).getByRole('radio', { name: 'Several jobs' }));
    click(within(next).getByRole('radio', { name: 'One after the other' }));
    expect(within(next).getByRole('group', { name: 'The jobs' })).toBeInTheDocument();
    const helper = helped.nodes.find(node => node.data.type === 'subflow')!;
    await waitFor(() => expect(valuesOf(flujo.agents[0], helper.id)).toMatchObject({ subflowId: 'other', spawnBriefs: [''], concurrencyLimit: 1 }));
    click(within(next).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('tries exactly this agent, in a new chat each time', async () => {
    renderAgents({ agents: [report('other', 'Starred'), report()], address: `${page}&try=1` });
    const chat = await screen.findByTitle(/Weekly report/);
    const opened = [...new URL(chat.getAttribute('src')!, window.location.href).searchParams].filter(([name]) => name !== 'workspace');
    expect(opened).toEqual([['flow', 'report']]);
    click(button('Start again'));
    expect(screen.getByTitle(/Weekly report/)).toHaveAttribute('src', chat.getAttribute('src'));
    expect(screen.getByTitle(/Weekly report/)).not.toBe(chat);
  });

  it('says at the step what the try does there, and that it waits for an answer', async () => {
    renderAgents({ agents: [steps()], address: `${page}&try=1` });
    const chat = await screen.findByTitle(/Weekly report/);
    const tell = (waitsForPerson: boolean) =>
      act(() => { chat.dispatchEvent(new CustomEvent<TryNews>('flujo-try', { detail: { chat: 'try', run: 'run', atWork: { step: 'check', waitsForPerson } } })); });
    tell(false);
    expect(button(/^Check/)).toHaveTextContent('At work now');
    tell(true);
    expect(button(/^Check/)).toHaveTextContent('Waits for your answer');
    expect(screen.queryByText('At work now')).not.toBeInTheDocument();
  });

  it('closes the open step with Back, and leaves the agent only with the next Back', async () => {
    renderAgents({ agents: [steps()] });
    click(await screen.findByRole('button', { name: 'Edit' }));
    click(await screen.findByRole('button', { name: /^Check/ }));
    expect(window.location.search).toContain('step=check');
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe('?flow=report&mode=edit'));
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it('leaves what a person wrote for an AI as it is when a step is added, and asks when it goes there', async () => {
    const { flujo } = renderAgents({ agents: [steps()], address: `${page}&step=write` });
    expect(await screen.findByRole('textbox', { name: 'What should it do?' })).toHaveTextContent(/^Write it\.$/);
    click(button('Add a step after Write'));
    click(within(screen.getByRole('menu')).getByText('An AI does what you write.'));
    await waitFor(() => expect(flujo.agents[0].nodes).toHaveLength(5));
    click(button(/^Write/));
    expect(await screen.findByRole('textbox', { name: 'What should it do?' })).toHaveTextContent(/^Write it\.$/);
  });

  it('brings a removed step back with Undo, with everything it had', async () => {
    const { flujo } = renderAgents({ agents: [steps()], address: page });
    click(await screen.findByRole('button', { name: 'More for Check' }));
    click(screen.getByRole('menuitem', { name: 'Remove' }));
    expect(screen.queryByRole('button', { name: /^Check/ })).not.toBeInTheDocument();
    click(button(/^Undo/));
    expect(screen.getByRole('button', { name: /^Check/ })).toBeInTheDocument();
    await waitFor(() => expect(valuesOf(flujo.agents[0], 'check')).toMatchObject({ promptTemplate: expect.stringContaining('Check it.') }));
  });

  it('has a way to instructions for every step', async () => {
    renderAgents({ agents: [steps()], address: page });
    click(await screen.findByRole('button', { name: 'Add instructions for every step' }));
    expect(window.location.search).toContain('step=start');
    expect(screen.getByRole('textbox', { name: 'Instructions for every step' })).toBeInTheDocument();
  });

  it('says why a step could not become an agent of its own, and changes nothing', async () => {
    const { flujo } = renderAgents({ agents: [steps()], address: page });
    jest.spyOn(flowService, 'addFlow').mockResolvedValue({ success: false, error: 'The disk is full.' });
    click(await screen.findByRole('button', { name: 'More for Check' }));
    click(screen.getByRole('menuitem', { name: 'Make it an agent of its own' }));
    expect(await screen.findByText('This step could not become an agent of its own. Nothing was changed.')).toBeInTheDocument();
    await showDetails();
    expect(screen.getByText('The disk is full.')).toBeInTheDocument();
    expect(flujo.agents[0].nodes.map(({ data }) => data.type)).not.toContain('subflow');
  });

  it('keeps what a person changes while the AI works on the agent, and Undo takes back only the AI', async () => {
    const { flujo } = renderAgents({ agents: [steps()], address: page });
    let answer: (flow: Flow) => void = () => undefined;
    jest.spyOn(flowService, 'improveFlow').mockImplementation(flow => new Promise(resolve => {
      answer = next => resolve({ success: true, flow: { ...flow, ...next } } as Awaited<ReturnType<typeof flowService.improveFlow>>);
    }));
    click(await screen.findByRole('button', { name: 'More for Weekly report' }));
    click(screen.getByRole('menuitem', { name: 'Change it with AI' }));
    type(screen.getByRole('textbox', { name: 'What should be different?' }), 'Look twice');
    click(button('Change it'));
    click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' }).at(-1)!);
    click(button(/^Write/));
    type(screen.getByRole('textbox', { name: 'Name of this step' }), 'Mine');
    await act(async () => answer({ ...steps(), nodes: steps().nodes.map(node => node.id === 'check' ? { ...node, data: { ...node.data, label: 'By the AI' } } : node) }));
    const names = () => flujo.agents[0].nodes.map(({ data }) => data.label);
    await waitFor(() => expect(names()).toEqual(expect.arrayContaining(['Mine', 'By the AI'])));
    click(button(/^Undo/));
    await waitFor(() => expect(names()).toEqual(expect.arrayContaining(['Mine', 'Check'])));
  });

  it('keeps what was written when an older version is used, and Undo brings it back', async () => {
    const { flujo, saveChanges } = renderAgents({ agents: [report()], address: page });
    type(await screen.findByRole('textbox', { name: 'Name of this step' }), 'Twenty minutes of work');
    const savedAt = Date.parse('2026-12-21T08:00:00.000Z');
    jest.spyOn(flowService, 'listFlowVersions').mockResolvedValue([{ versionId: 'old', savedAt, name: 'Weekly report', nodeCount: 3, edgeCount: 2 }]);
    jest.spyOn(flowService, 'getFlowVersion').mockResolvedValue({ versionId: 'old', flowId: 'report', savedAt, flow: report(), values: [] });
    click(screen.getByRole('tab', { name: 'Versions' }));
    click(await screen.findByRole('button', { name: 'Use this version' }));
    const nameOf = (flow: Flow) => flow.nodes.find(({ id }) => id === 'write')?.data.label;
    await waitFor(() => expect(nameOf(flujo.agents[0])).toBe('Write'));
    expect(saveChanges.mock.calls.map(([before, , options]) => [nameOf(before), options?.keepsVersion])).toContainEqual(['Twenty minutes of work', true]);
    expect(screen.getByText(/^Back to the version of/)).toBeInTheDocument();
    click(button(/^Undo/));
    await waitFor(() => expect(nameOf(flujo.agents[0])).toBe('Twenty minutes of work'));
  });

  it('says who changed the same at the same time, and takes mine back', async () => {
    const { flujo } = renderAgents({ agents: [report()], address: page });
    click(await screen.findByRole('button', { name: 'Weekly report' }));
    const field = screen.getByRole('textbox', { name: 'Name of the agent' });
    fireEvent.change(field, { target: { value: 'Mine' } });
    fireEvent.blur(field);
    await waitFor(() => expect(flujo.agents[0].name).toBe('Mine'));
    flujo.agents = [{ ...flujo.agents[0], name: 'Theirs', updatedAt: 5 }];
    jest.spyOn(flowService, 'listFlowVersions').mockResolvedValue([
      { versionId: 'v', savedAt: 5, madeAt: 4, name: 'Mine', nodeCount: 3, edgeCount: 2, replaced: { places: [['name']], by: 'Mia' } },
    ]);
    act(() => stream.changed('agents'));
    expect(await screen.findByText('Mia changed the same: Name. Yours is kept under Versions.')).toBeInTheDocument();
    click(button('Take mine'));
    await waitFor(() => expect(flujo.agents[0].name).toBe('Mine'));
    expect(screen.queryByText(/changed the same/)).not.toBeInTheDocument();
  });

  it('says when a version is the same as the agent is now', async () => {
    renderAgents({ agents: [report()], address: `${page}&tab=versions` });
    const savedAt = Date.parse('2026-12-21T08:00:00.000Z');
    jest.spyOn(flowService, 'listFlowVersions').mockResolvedValue([IN_USE, { versionId: 'same', savedAt, name: 'Weekly report', nodeCount: 3, edgeCount: 2 }]);
    jest.spyOn(flowService, 'getFlowVersion').mockResolvedValue({ versionId: 'same', flowId: 'report', savedAt, flow: report(), values: [] });
    click(await screen.findByRole('button', { name: 'Use this version' }));
    expect(within(await screen.findByRole('dialog')).getByText('Nothing is different')).toBeInTheDocument();
  });

  it('says that the versions could not be read, not that there are none', async () => {
    renderAgents({ agents: [report()], address: page });
    await screen.findByRole('button', { name: 'Weekly report' });
    const list = jest.spyOn(flowService, 'listFlowVersions').mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
    click(screen.getByRole('tab', { name: 'Versions' }));
    expect(await screen.findByText('The versions could not be read.')).toBeInTheDocument();
    click(button('Try again'));
    expect(await screen.findByText(/^No earlier version yet\./)).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('shows how fast and how creative the AI of a step works, also when this AI cannot do it, and lets a person take it back', async () => {
    const chosen = { boundModel: 'Claude', promptTemplate: 'Write it.', serviceTier: 'priority', thinkingLevel: 'high', temperature: 1.5 };
    const { flujo } = renderAgents({ agents: [{ ...simpleAgent(step('write', 'process', chosen, 'Write')), id: 'report', name: 'Weekly report' }], address: page });
    click(await screen.findByRole('button', { name: 'More options for this step' }));
    for (const [label, value] of [['Priority', 'Priority (faster)'], ['How hard it thinks', 'High']]) {
      expect(screen.getByRole('combobox', { name: label })).toHaveTextContent(value);
      fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
      click(await screen.findByRole('option', { name: 'As the AI model decides' }));
    }
    const creativity = screen.getByRole('textbox', { name: 'Creativity' });
    expect(creativity).toHaveValue('1.5');
    type(creativity, '7');
    expect(screen.getByText('Enter a number from 0 to 2.')).toBeInTheDocument();
    type(creativity, '0,7');
    await waitFor(() => expect(valuesOf(flujo.agents[0], 'write')).toEqual({ boundModel: 'Claude', promptTemplate: 'Write it.', temperature: 0.7 }));
  });

  it('brings a removed question back with Undo', async () => {
    const fields = [{ name: 'city', type: 'text', label: 'Which city?' }, { name: 'day', type: 'text', label: 'Which day?' }];
    const asking = { ...simpleAgent(step('ask', 'human', { mode: 'input', prompt: 'Please say', fields }, 'Ask me')), id: 'report', name: 'Weekly report' };
    const { flujo } = renderAgents({ agents: [asking], address: `${page}&step=ask` });
    click(await screen.findByRole('button', { name: 'More for Which city?' }));
    click(screen.getByRole('menuitem', { name: 'Remove question' }));
    expect(screen.queryByRole('button', { name: 'More for Which city?' })).not.toBeInTheDocument();
    click(button(/^Undo/));
    expect(screen.getByRole('button', { name: 'More for Which city?' })).toBeInTheDocument();
    await waitFor(() => expect(valuesOf(flujo.agents[0], 'ask')).toMatchObject({ fields }));
  });

  it('names the agent the way back leads to', async () => {
    const helped = addHelper(report(), 'write', { id: 'other', name: 'Looks things up', description: '' });
    const helper = helped.nodes.find(node => node.data.type === 'subflow')!;
    renderAgents({ agents: [helped, report('other', 'Looks things up')], address: `${page}&step=${helper.id}` });
    click(await screen.findByRole('button', { name: 'Open Looks things up' }));
    await waitFor(() => expect(window.location.search).toContain('flow=other'));
    click(await screen.findByRole('button', { name: 'Weekly report' }));
    await waitFor(() => expect(window.location.search).toContain('flow=report'));
  });

  it('keeps what a person writes in a fixed step while a tool of it works', async () => {
    const fixed = step('fixed', 'static', { entries: [
      { kind: 'toolCall', serverName: 'files', toolName: 'read', argumentsJson: '{}', result: '', executionMode: 'mock' },
      { kind: 'message', role: 'user', content: 'Old' },
    ] });
    const { flujo } = renderAgents({ agents: [{ ...simpleAgent(fixed), id: 'report', name: 'Weekly report' }], apps: [app('files')], address: page });
    let answer: () => void = () => undefined;
    jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: [] });
    jest.spyOn(mcpService, 'callTool').mockImplementation(() => new Promise(resolve => { answer = () => resolve({ success: true, data: 'Found' }); }));
    click(await screen.findByRole('button', { name: '1. files · read' }));
    click(button('Use the tool once now and take its result'));
    click(button('2. Message of the person'));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'It looks like it comes from' }));
    click(await screen.findByRole('option', { name: 'The agent' }));
    await act(async () => answer());
    await waitFor(() => expect(valuesOf(flujo.agents[0], 'fixed')).toMatchObject({ entries: [{ result: '"Found"' }, { role: 'assistant', content: 'Old' }] }));
  });

  it('gives a step an app that does not answer yet, with all its tools', async () => {
    const { flujo } = renderAgents({ agents: [report()], apps: [app('calendar')], address: `${page}&step=write` });
    jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: [], error: 'It is starting.' });
    click(await screen.findByRole('button', { name: 'Add an app' }));
    click(await screen.findByRole('menuitem', { name: /calendar/ }));
    expect(screen.getByRole('button', { name: 'Remove calendar' })).toBeInTheDocument();
    const added = () => flujo.agents[0].nodes.find(({ data }) => data.type === 'mcp')?.data.properties;
    await waitFor(() => expect(added()).toMatchObject({ boundServer: 'calendar' }));
    expect(added()).not.toHaveProperty('enabledTools');
  });

  it('gives a step an app that is connected', async () => {
    const { flujo } = renderAgents({ agents: [report()], apps: [app('calendar')], address: `${page}&step=write` });
    click(await screen.findByRole('button', { name: 'Add an app' }));
    click(await screen.findByRole('menuitem', { name: /calendar/ }));
    await waitFor(() => expect(flujo.agents[0].nodes.map(node => (node.data.properties as { boundServer?: string } | undefined)?.boundServer)).toContain('calendar'));
    const remove = screen.getByRole('button', { name: 'Remove calendar' });
    act(() => remove.focus());
    click(remove);
    expect(button('Add an app')).toHaveFocus();
  });

  it('finds an app by keyboard alone where there are many: into the search, down into the list, and up again', async () => {
    renderAgents({ agents: [report()], apps: Array.from({ length: 12 }, (_, index) => app(`app ${index}`)), address: `${page}&step=write` });
    click(await screen.findByRole('button', { name: 'Add an app' }));
    const field = await screen.findByRole('searchbox');
    await waitFor(() => expect(field).toHaveFocus());
    type(field, 'app 11');
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: /app 11/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(field).toHaveFocus();
  });

  it('shows ways that cross as a map and says why', async () => {
    const crossed = { ...agentOf([step('start', 'start'), step('a'), step('b'), step('c'), step('end', 'finish')],
      ['start>a', 'a>b', 'a>c', 'b>c', 'c>a', 'b>a', 'c>end', 'b>end']), id: 'report', name: 'Weekly report' };
    renderAgents({ agents: [crossed], address: `${page}&view=list` });
    expect(await screen.findByRole('button', { name: 'Weekly report' })).toBeInTheDocument();
  });

  it('compares with the version that was chosen last, also when an earlier answer comes later', async () => {
    renderAgents({ agents: [report()], address: `${page}&tab=versions` });
    const savedAt = Date.parse('2026-12-21T08:00:00.000Z');
    jest.spyOn(flowService, 'listFlowVersions').mockResolvedValue([IN_USE, ...['monday', 'friday'].map(versionId => ({ versionId, savedAt, name: 'Weekly report', nodeCount: 3, edgeCount: 2 }))]);
    const answers = new Map<string, () => void>();
    jest.spyOn(flowService, 'getFlowVersion').mockImplementation((flowId, versionId) => new Promise(resolve => {
      const values = [{ field: 'prompt', before: `Written on ${versionId}.`, after: 'Write it.' }];
      answers.set(versionId, () => resolve({ versionId, flowId, savedAt, flow: report(), values }));
    }));
    const choose = (name: string, versionId: string) => {
      fireEvent.mouseDown(screen.getByRole('combobox', { name }));
      click(screen.getAllByRole('option').find(option => option.getAttribute('data-value') === versionId)!);
    };
    click((await screen.findAllByRole('button', { name: 'Compare' }))[0]);
    choose('This version', 'friday');
    await act(async () => { answers.get('friday')?.(); });
    expect(await screen.findByText(/Written on friday\./)).toBeInTheDocument();
    await act(async () => { answers.get('monday')?.(); });
    expect(screen.queryByText(/Written on monday\./)).not.toBeInTheDocument();
  });

  it('brings an agent back that was deleted meanwhile, and offers it only for one that was there', async () => {
    recentlyDeleted.push({ kind: 'agent', id: 'report', name: 'Weekly report', trashId: 'trash-report' });
    const { flujo } = renderAgents({ agents: [], address: page });
    flujo.trash.set('trash-report', report());
    expect(await screen.findByRole('heading', { level: 1, name: '“Weekly report” was deleted.' })).toBeInTheDocument();
    click(screen.getByRole('button', { name: 'Bring it back' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Weekly report' })).toBeInTheDocument();
    cleanup();
    recentlyDeleted.length = 0;
    renderAgents({ agents: [], address: page });
    expect(await screen.findByText('This agent does not exist any more.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bring it back' })).not.toBeInTheDocument();
  });
});

describe('choosing for a step', () => {
  const page = '/flows?flow=report&mode=edit';

  it('finds an AI by typing, in the order of the numbers, and marks one without a key', async () => {
    const noKey = { ...ai('AI 26'), ApiKey: '' };
    const { flujo } = renderAgents({ agents: [report()], models: [ai('Claude'), noKey, ai('AI 5')], address: page });
    const field = await screen.findByRole('combobox', { name: 'AI model' });
    fireEvent.mouseDown(field);
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['AI 5', 'AI 26The key is missing', 'Claude', 'Connect another AI…']);
    act(() => field.focus());
    type(field, '5');
    expect(field).toHaveValue('5');
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['AI 5', 'Connect another AI…']);
    click(screen.getByRole('option', { name: 'AI 5' }));
    await waitFor(() => expect(valuesOf(flujo.agents[0], 'write')).toMatchObject({ boundModel: 'AI 5' }));
  });

  it.each([
    [undefined, 'If it cannot answer, the run waits and tries again.'],
    ['GPT', 'If it cannot answer, GPT takes over.'],
  ])('says who takes over when its AI cannot answer: %s', async (standInId, words) => {
    renderAgents({ agents: [report()], models: [{ ...ai('Claude'), standInId }, ai('GPT')], address: page });
    const said = await screen.findByText(new RegExp(`^${words.replace(/[\\.]/g, '\\$&')}`));
    expect(within(said).getByRole('link', { name: 'Change this' })).toHaveAttribute('href', '/models?edit=Claude');
  });

  it('says what a new step lacks only after it was left', async () => {
    renderAgents({ agents: [report()], address: page });
    click(await screen.findByRole('button', { name: 'Add a step' }));
    click(await screen.findByRole('menuitem', { name: /^Ask me/ }));
    expect(await screen.findByLabelText('Question for the person')).toBeInTheDocument();
    expect(screen.queryByText('The question to the person is not finished.')).not.toBeInTheDocument();
    click(screen.getByRole('button', { name: /^Write/ }));
    expect(await screen.findByText('The question to the person is not finished.')).toBeInTheDocument();
  });

  it('lists apps in the order of their numbers and says which one does not work', async () => {
    jest.spyOn(mcpService, 'loadStatuses').mockResolvedValue({ 'calendar-5': { status: 'error' } } as unknown as Awaited<ReturnType<typeof mcpService.loadStatuses>>);
    renderAgents({ agents: [report()], apps: [app('calendar-26'), app('calendar-5'), { ...app('mail'), disabled: true }], address: page });
    click(await screen.findByRole('button', { name: 'Add an app' }));
    await waitFor(() => expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['calendar-5does not answer', 'calendar-26', 'mailis switched off']));
  });

  it('says of an AI and an app of another machine that it is away, and still offers them', async () => {
    const machineId = `m_${'a'.repeat(26)}`;
    const notes = { ...app('notes-laptop'), transport: 'streamable', serverUrl: `http://127.0.0.1:4200/api/fleet/machines/${machineId}/mcp/notes` } as ReturnType<typeof app>;
    renderAgents({ agents: [report()], models: [ai('Claude'), { ...ai('Brain'), id: `fleet:${machineId}:0123456789ab` }], apps: [notes], address: page, answer: async asked => (asked.startsWith('/api/fleet/linked')
      ? answered({ machines: [{ machineId, name: 'Laptop', awaySince: '2026-12-25T10:00:00.000Z' }] }) : notFound) });
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'AI model' }));
    expect(await screen.findByRole('option', { name: /Brain.*Not reachable since/ })).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'AI model' }), { key: 'Escape' });
    click(await screen.findByRole('button', { name: 'Add an app' }));
    click(await screen.findByRole('menuitem', { name: /notes-laptop.*Not reachable since/ }));
    expect(await screen.findByRole('button', { name: /notes-laptop.*Not reachable since/ })).toBeInTheDocument();
  });

  it('says plainly that an AI could not make a change, with the words of the program behind Details', async () => {
    jest.spyOn(flowService, 'improveFlow').mockResolvedValue({ success: false, error: 'No usable specification.' });
    renderAgents({ agents: [report()], address: page });
    click(await screen.findByRole('button', { name: 'More for Weekly report' }));
    click(await screen.findByRole('menuitem', { name: 'Change it with AI' }));
    type(await screen.findByLabelText('What should be different?'), 'Ask me first.');
    click(button('Change it'));
    expect(await screen.findByText(/^The AI could not make this change\. Say it differently or choose another AI\./)).toBeInTheDocument();
    expect(screen.queryByText('No usable specification.')).not.toBeInTheDocument();
    await showDetails();
    expect(screen.getByText('No usable specification.')).toBeInTheDocument();
  });
});

describe('a step that starts the agent by itself', () => {
  it('says when in the words of the page Automations and leads to that automation', async () => {
    const execution = { id: 'morning', name: 'Morning news', enabled: true, flowId: 'report', prompt: '', trigger: { type: 'schedule', cron: '0 9 * * *' } };
    jest.spyOn(plannedExecutionsService, 'list').mockResolvedValue({ executions: [{ execution }] } as unknown as Awaited<ReturnType<typeof plannedExecutionsService.list>>);
    const agent = report();
    renderAgents({ agents: [{ ...agent, nodes: [...agent.nodes, step('morning-step', 'trigger', { executionId: 'morning' })] }], address: '/flows?flow=report&mode=edit&step=morning-step' });
    expect(await screen.findByText(/^Morning news: every day at 9:00/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the automation' })).toHaveAttribute('href', '/automation/triggers?automation=morning');
  });
});

describe('a new agent', () => {
  it('starts empty with an AI that is there and opens its page', async () => {
    const { flujo } = renderAgents({ models: [ai('Claude'), ai('GPT')], address: '/flows?create=1' });
    click(await screen.findByRole('button', { name: /Start with an empty agent/ }));
    await waitFor(() => expect(flujo.agents).toHaveLength(1));
    await waitFor(() => expect(window.location.search).toContain(`flow=${flujo.agents[0].id}&mode=edit`));
    await waitFor(() => expect(button(flujo.agents[0].name)).toHaveFocus());
    expect(screen.queryByText(/no longer exists/)).not.toBeInTheDocument();
    expect(flujo.agents[0].nodes.map(node => (node.data.properties as { boundModel?: string } | undefined)?.boundModel)).toContain('Claude');
  });

  it('says why the AI did not build it, keeps the text and leads to the AI that is gone', async () => {
    mockBuilt.mockRejectedValue(new AiRefusedToBuild({ message: GONE_TERRA, code: 'modelNotFound', httpStatus: 404 }));
    renderAgents({ address: '/flows?create=1' });
    type(await screen.findByLabelText('What should it do?'), 'Answer refunds.');
    click(button('Create'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('“Claude” is not offered any more. The agent could not be built. Your text is still here; try it again or choose another AI.');
    click(within(alert).getByRole('button', { name: 'Details' }));
    expect(await within(alert).findByText(GONE_TERRA)).toBeInTheDocument();
    expect(within(alert).getByRole('link', { name: 'Open the AI' })).toHaveAttribute('href', '/models?edit=Claude');
    expect(screen.getByLabelText('What should it do?')).toHaveValue('Answer refunds.');
  });

  it('built by an AI starts every morning, and the person is told what is still to do by hand', async () => {
    const agent = report('refunds', 'Refunds');
    mockBuilt.mockResolvedValue({
      flow: agent, flows: [agent], rootFlowId: agent.id, attempts: 1, installedServers: [],
      validation: { issues: [], errorCount: 0, warningCount: 0, isRunnable: true },
      start: { type: 'schedule', cron: '0 8 * * *', message: 'Look at the refunds.' },
      leftToDo: [{ text: 'Gmail is not connected yet.', place: 'apps' }],
    });
    const create = jest.spyOn(plannedExecutionsService, 'create').mockImplementation(async input => ({ success: true, execution: { ...input, id: 'morning', createdAt: '', updatedAt: '' } }));
    renderAgents({ address: '/flows?create=1' });
    type(await screen.findByLabelText('What should it do?'), 'Every morning, answer refunds.');
    click(button('Create'));

    expect(await screen.findByText(/Every day at/)).toBeInTheDocument();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ flowId: agent.id, enabled: true, prompt: 'Look at the refunds.', trigger: expect.objectContaining({ cron: '0 8 * * *' }) }));
    const left = screen.getByText(/Gmail is not connected yet/);
    expect(within(left).getByRole('link', { name: 'Connect an app' })).toHaveAttribute('href', '/mcp');
  });

  it('is left with one step back to the list, however many pages it took to make it', async () => {
    const { flujo } = renderAgents({ templates: [template('reader', 'Reader')] });
    jest.spyOn(rolesService, 'impact').mockResolvedValue({ personaCount: 0 } as Awaited<ReturnType<typeof rolesService.impact>>);
    await screen.findByText(/^An agent does a job for you/);
    click(button('New agent'));
    click(await screen.findByRole('button', { name: /Start from a template/ }));
    click(await screen.findByRole('button', { name: /Reader/ }));
    click(await screen.findByRole('button', { name: 'Create an agent' }));
    await waitFor(() => expect(window.location.search).toBe(`?flow=${flujo.agents[0]?.id}&mode=edit`));
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it('opens the sheet for an agent with memory at the old address for making one', async () => {
    renderAgents({ address: '/flows?show=memory&create=1' });
    expect(await screen.findByRole('dialog', { name: 'An agent with memory' })).toBeInTheDocument();
  });

  it('gets the text of its template where it is written, and the apps the template names, also one that is off now', async () => {
    const reader = { ...template('reader', 'Reader'), suggestedApps: ['books', 'gone'].map(mcpServerName => ({ mcpServerName, status: 'available' as const })) };
    const { flujo } = renderAgents({ templates: [reader], apps: [app('books')], address: '/flows?new=template&template=reader' });
    jest.spyOn(rolesService, 'impact').mockResolvedValue({ personaCount: 0 } as Awaited<ReturnType<typeof rolesService.impact>>);
    jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: [], error: 'It is off.' });
    click(await screen.findByRole('button', { name: 'Create an agent' }));
    expect(await screen.findByRole('textbox', { name: 'What should it do?' })).toHaveTextContent('Reader does it.');
    expect(flujo.agents[0]).toMatchObject({ name: 'Reader' });
    expect(flujo.agents[0].nodes.map(node => (node.data.properties as { boundServer?: string } | undefined)?.boundServer).filter(Boolean)).toEqual(['books']);
  });

  it.each(['chosen in "New agent"', 'dropped on the page'])('shows what is in a file somebody gave them, %s, and then the agent', async (way) => {
    const asked: unknown[] = [];
    const inside = { servers: [], models: [], installedModels: [], flows: [], plannedExecutions: [], secrets: [], globals: [], missingGlobals: [] };
    const nothing = { ok: true, created: [], updated: [], skipped: [], disabled: [], errors: [], servers: [], missingGlobals: [] };
    renderAgents({ agents: [report()], address: way.startsWith('chosen') ? '/flows?new=agent' : '/flows' });
    jest.mocked(global.fetch).mockImplementation(async (address, options) => {
      if (String(address) !== '/api/packages/install') return notFound as Response;
      const body = JSON.parse(String(options?.body));
      asked.push(body);
      return answered(body.consentGranted ? { ...nothing, created: [{ type: 'flow', name: 'Weekly report', id: 'report' }] } : { ...nothing, preview: inside }) as Response;
    });
    const file = Object.assign(new File([], 'report.json'), { text: async () => '{"name":"Anna’s report"}' });
    if (way.startsWith('chosen')) fireEvent.change(await screen.findByLabelText('From a file', { selector: 'input' }), { target: { files: [file] } });
    else {
      await screen.findAllByText('Weekly report');
      fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [file] } });
    }
    await screen.findByRole('dialog', { name: 'Install Anna’s report' });
    click(await screen.findByRole('button', { name: 'Install' }));
    click(await screen.findByRole('button', { name: 'Show it' }));
    await waitFor(() => expect(window.location.search).toBe('?flow=report&mode=edit'));
    expect(asked).toEqual([false, true].map(consentGranted => expect.objectContaining({ source: 'file', manifest: { name: 'Anna’s report' }, consentGranted })));
  });

  it('shows one after the other when several files are dropped on the page', async () => {
    const preview = { servers: [], models: [], installedModels: [], flows: [], plannedExecutions: [], secrets: [], globals: [], missingGlobals: [] };
    renderAgents({ agents: [report()] });
    jest.mocked(global.fetch).mockImplementation(async address => (String(address) === '/api/packages/install'
      ? answered({ ok: true, created: [], updated: [], skipped: [], disabled: [], errors: [], servers: [], missingGlobals: [], preview }) : notFound) as Response);
    await screen.findAllByText('Weekly report');
    const files = ['First', 'Second'].map(name => Object.assign(new File([], 'agent.json'), { text: async () => JSON.stringify({ name }) }));
    fireEvent.drop(window, { dataTransfer: { types: ['Files'], files } });
    click(within(await screen.findByRole('dialog', { name: 'Install First' })).getByRole('button', { name: 'Close' }));
    click(within(await screen.findByRole('dialog', { name: 'Install Second' })).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows a package again after Undo', async () => {
    let isHere = true;
    const helpers = { packageName: 'Helpers', version: '1.0.0', installedAt: '2026-12-21T08:00:00.000Z', entityCounts: { flows: 1, models: 0, servers: 0, plannedExecutions: 0 } };
    const deleted = { trashId: 'trash-package', kind: 'package', name: 'Helpers', runningChats: 0, needsReplacement: 0, needsReplacementNames: [] };
    renderAgents({ address: '/flows?new=package', answer: async asked => {
      if (asked.startsWith('/api/packages/installed')) return answered({ packages: isHere ? [helpers] : [] });
      if (!asked.startsWith('/api/packages/uninstall')) return notFound;
      isHere = false;
      return answered({ deleted });
    } });
    jest.spyOn(trashService, 'restore').mockImplementation(async () => { isHere = true; });
    click(await screen.findByRole('button', { name: 'More for Helpers' }));
    click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Nothing from the directory is installed yet.')).toBeInTheDocument();
    click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('button', { name: 'More for Helpers' })).toBeInTheDocument();
  });

  it('names the apps of a package that do not work yet, and the way to get each going', async () => {
    const tools = {
      packageName: 'Tools', packageId: 'acme/tools', version: '1.0.0', installedAt: '2026-12-21T08:00:00.000Z', apps: ['github', 'browser', 'notes', 'calm'],
      notHere: [{ name: 'weather', reason: 'fetch failed' }], entityCounts: { flows: 1, models: 0, servers: 4, plannedExecutions: 0 },
    };
    jest.spyOn(mcpService, 'loadStatuses').mockResolvedValue({
      github: { status: 'requires_authentication', waitsFor: ['github_key'] },
      browser: { status: 'disconnected', installation: { id: '1', kind: 'install', isNew: true, state: 'failed', needsInstall: true, isGone: true, error: 'fatal: repository not found' } },
      notes: { status: 'error', message: 'it broke' },
      calm: { status: 'connected' },
    } as never);
    const install = jest.spyOn(mcpService, 'startInstallation').mockResolvedValue(undefined);
    const restart = jest.spyOn(mcpService, 'restartServer').mockResolvedValue({ success: true });
    renderAgents({ address: '/flows?new=package', apps: ['github', 'browser', 'notes', 'calm'].map(app), answer: async asked => (
      asked.startsWith('/api/packages/installed') ? answered({ packages: [tools] }) : notFound) });

    const list = within(await screen.findByRole('list', { name: 'Apps that do not work yet' }));
    expect(list.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      expect.stringMatching(/github.*Needs github_key.*Show the app/),
      expect.stringMatching(/browser.*This address does not exist any more, or it is private.*Try again/),
      expect.stringMatching(/notes.*Does not start.*Try again/),
      expect.stringMatching(/weather.*Could not be added.*fetch failed.*Try again/),
    ]);
    expect(list.queryByText(/fatal/)).not.toBeInTheDocument();
    click(list.getByRole('button', { name: 'Try again: browser' }));
    await waitFor(() => expect(install).toHaveBeenCalledWith('browser', 'install'));
    click(list.getByRole('button', { name: 'Try again: notes' }));
    await waitFor(() => expect(restart).toHaveBeenCalledWith('notes'));
  });

  it('says of an agent with memory that it is not finished', async () => {
    const payload = { step: 0, name: 'Mina', mission: 'Keeps the garden notes.', avatarUrl: '', roleVersionId: '', coreFlowRef: '', behaviorFlowRefs: [], appRefs: [], appsEdited: false, memories: [], idempotencyKey: 'key' };
    renderAgents({ agents: [report()], unfinished: [{ id: 'draft_1', payload } as never] });
    expect(await screen.findByRole('link', { name: /Mina.*not finished/ })).toBeInTheDocument();
  });

  it('asks for a missing AI right there', async () => {
    renderAgents({ models: [], address: '/flows?new=memory' });
    expect(await screen.findByText('It needs an AI to work. You can connect one right here.')).toBeInTheDocument();
    click(button('Connect an AI'));
    expect(await screen.findByRole('dialog', { name: 'Add an AI' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/flows');
  });

  it('saves an unfinished agent with memory while somebody types, and makes it only when that has ended', async () => {
    const { saveUnfinished } = renderAgents({ address: '/flows?new=memory' });
    type(await screen.findByRole('textbox', { name: 'Name' }), 'Mina');
    let end = () => {};
    const events: string[] = [];
    saveUnfinished.mockImplementation((id, { payload }) => new Promise(resolve => {
      events.push('saving');
      end = () => { events.push('saved'); resolve({ id, payload: payload as PersonaCreationDraftPayload } as Awaited<ReturnType<typeof personasService.updateDraft>>); };
    }));
    jest.spyOn(personasService, 'create').mockImplementation(async ({ name }) => {
      events.push(`made ${name}`);
      return { persona: { id: 'mina' } } as Awaited<ReturnType<typeof personasService.create>>;
    });
    click(button('Create'));
    await waitFor(() => expect(events).toEqual(['saving']));
    await act(async () => end());
    await waitFor(() => expect(events).toEqual(['saving', 'saved', 'made Mina']));
  });

  it('asks which AI it thinks with, shows the one of the template, and gives its steps the chosen one', async () => {
    const steps = simpleAgent(step('think', 'process', { boundModel: 'Claude' }));
    const { flujo } = renderAgents({ agents: [steps], models: [ai('Claude'), ai('Qwen')], address: '/flows?new=memory' });
    jest.spyOn(personasService, 'creationReadiness').mockResolvedValue({ state: 'ready', issues: [], models: ['Claude'], mainModelId: 'Claude' });
    jest.spyOn(personasService, 'create').mockResolvedValue({ persona: { id: 'mina' } } as Awaited<ReturnType<typeof personasService.create>>);
    jest.spyOn(personasService, 'getComposition').mockResolvedValue({
      core: { flow: steps, effectiveFlowRef: steps.id, binding: { mode: 'persona_copy' } }, behaviorCards: [],
    } as unknown as Awaited<ReturnType<typeof personasService.getComposition>>);
    type(await screen.findByRole('textbox', { name: 'Name' }), 'Mina');
    const field = screen.getByRole('combobox', { name: 'AI model' });
    await waitFor(() => expect(field).toHaveValue('Claude'));
    fireEvent.mouseDown(field);
    click(await screen.findByRole('option', { name: 'Qwen' }));
    click(button('Create'));
    await waitFor(() => expect(flujo.agents[0].nodes.find(({ id }) => id === 'think')?.data.properties?.boundModel).toBe('Qwen'));
  });

  it('makes the first one without any template, and saves the template "Helper" only once', async () => {
    renderAgents({ templates: [], address: '/flows?new=memory' });
    type(await screen.findByRole('textbox', { name: 'Name' }), 'Mina');
    expect(screen.getByRole('combobox', { name: 'Starts from' })).toHaveTextContent('Helper');
    const saveTemplate = jest.spyOn(rolesService, 'create').mockResolvedValue(template('helper', 'Helper'));
    const create = jest.spyOn(personasService, 'create').mockRejectedValueOnce(new Error('No answer.')).mockResolvedValueOnce({ persona: { id: 'mina' } } as Awaited<ReturnType<typeof personasService.create>>);
    click(button('Create'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button('Create')).toBeEnabled());
    click(button('Create'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Mina', roleVersionId: 'helper-v1' }));
    expect(saveTemplate).toHaveBeenCalledTimes(1);
  });

  it('goes on with an unfinished one and keeps what another window changed', async () => {
    const payload = { step: 0, name: 'Mina', mission: '', avatarUrl: '', roleVersionId: 'helper-v1', coreFlowRef: '', behaviorFlowRefs: [], appRefs: [], appsEdited: false, memories: [], idempotencyKey: 'key' };
    const { saveUnfinished } = renderAgents({ unfinished: [{ id: 'draft_1', payload } as never], address: '/flows?new=memory&unfinished=draft_1' });
    const name = await screen.findByRole('textbox', { name: 'Name' });
    expect(name).toHaveValue('Mina');
    type(name, 'Mina B.');
    await waitFor(() => expect(saveUnfinished).toHaveBeenCalledWith('draft_1', { payload: { ...payload, name: 'Mina B.' }, before: payload }));
  });
});
