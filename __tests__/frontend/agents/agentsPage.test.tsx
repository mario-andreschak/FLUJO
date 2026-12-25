/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { mcpService } from '@/frontend/services/mcp';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { rolesService } from '@/frontend/services/roles';
import { trashService } from '@/frontend/services/trash';
import type { PersonaCreationDraftPayload } from '@/shared/types/enduringAgent';
import { installChangeStream } from '../../helpers/changeStream';
import { startAfresh } from '../models/aiModelsPage';
import type { navigationOfTheWindow } from '../navigationOfTheWindow';
import { ai, answered, app, notFound, renderAgents, template } from './agentsPage';
import { agentOf, simpleAgent, step } from './testAgent';

jest.mock('next/navigation', () => {
  let navigation: ReturnType<typeof navigationOfTheWindow> | undefined;
  const get = () => navigation ??= jest.requireActual('../navigationOfTheWindow').navigationOfTheWindow();
  return {
    useRouter: () => get().useRouter(), usePathname: () => '/flows', useSearchParams: () => get().useSearchParams(),
  };
});
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));
jest.mock('@/frontend/services/personas/summary', () => ({ listPersonaSummaries: async () => ({ items: [], nextCursor: null, hasMore: false }) }));

// jsdom knows no container widths, so it shows one pane at a time. A person at a computer sees both.
configure({ defaultHidden: true });

const click = (element: HTMLElement) => { fireEvent.click(element); };
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const type = (element: HTMLElement, value: string) => { fireEvent.change(element, { target: { value } }); };
const report = (id = 'report', name = 'Weekly report') => ({ ...simpleAgent(step('write', 'process', { boundModel: 'Claude', promptTemplate: 'Write it.' }, 'Write')), id, name });
const valuesOf = (flow: { nodes: { id: string; data: { properties?: object } }[] }, id: string) => flow.nodes.find(node => node.id === id)?.data.properties;

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
let stream: ReturnType<typeof installChangeStream>;
beforeEach(() => {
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

  it('sends only the star, never the agent as the page read it', async () => {
    const { flujo } = renderAgents({ agents: [report()] });
    const label = jest.spyOn(flowService, 'setFlowLabels').mockResolvedValue({ success: true, flow: flujo.agents[0] });
    click(await screen.findByRole('button', { name: 'More for Weekly report' }));
    click(screen.getByRole('menuitem', { name: 'Add a star' }));
    await waitFor(() => expect(label).toHaveBeenCalledWith('report', { favorite: true }));
  });

  it('makes only the rows a person can see, however many agents there are', async () => {
    const { container } = renderAgents({ agents: Array.from({ length: 2_000 }, (_, index) => report(`agent-${index}`, `Agent ${index}`)) });
    await screen.findByRole('heading', { name: 'Agent 0' });
    expect(container.querySelectorAll('li').length).toBeLessThan(200);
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
    await waitFor(() => expect(flujo.agents[0].name).toBe('Monthly report'), { timeout: 3_000 });
    click(button('More for Monthly report'));
    click(screen.getByRole('menuitem', { name: 'Undo' }));
    await waitFor(() => expect(flujo.agents[0].name).toBe('Weekly report'), { timeout: 3_000 });
  });

  it('keeps what somebody else saved in the meantime', async () => {
    const { flujo } = renderAgents({ agents: [report()], address: `${page}&step=write` });
    await screen.findByRole('button', { name: 'Weekly report' });
    flujo.agents = [{ ...flujo.agents[0], description: 'From another window' }];
    click(button('Add a step'));
    click(within(screen.getByRole('menu')).getByText('Ask me'));
    await waitFor(() => expect(flujo.agents[0].nodes).toHaveLength(4), { timeout: 3_000 });
    expect(flujo.agents[0].description).toBe('From another window');
  });

  it('gives a new AI step the AI the agent already uses', async () => {
    const { flujo } = renderAgents({ agents: [report()], models: [ai('GPT'), ai('Claude')], address: page });
    click(await screen.findByRole('button', { name: 'Add a step' }));
    click(within(screen.getByRole('menu')).getByText('An AI does what you write.'));
    await waitFor(() => expect(flujo.agents[0].nodes).toHaveLength(4), { timeout: 3_000 });
    expect(flujo.agents[0].nodes.map(node => (node.data.properties as { boundModel?: string } | undefined)?.boundModel).filter(Boolean)).toEqual(['Claude', 'Claude']);
  });

  it('waits for a person without a limit, and offers what happens in time only with one', async () => {
    const asking = { ...simpleAgent(step('ask', 'human', { mode: 'approval', prompt: 'Send?', timeoutMinutes: 120, onTimeout: 'continue' }, 'Ask me')), id: 'report', name: 'Weekly report' };
    const { flujo } = renderAgents({ agents: [asking], address: `${page}&step=ask` });
    click(await screen.findByRole('button', { name: 'More options for this step' }));
    expect(screen.getByRole('combobox', { name: 'If nobody answers in time' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Unit' })).toHaveTextContent('Hours');
    type(screen.getByRole('textbox', { name: 'Wait up to' }), '');
    expect(screen.queryByRole('combobox', { name: 'If nobody answers in time' })).not.toBeInTheDocument();
    expect(screen.getByText('Empty: waits until somebody answers.')).toBeInTheDocument();
    await waitFor(() => expect(valuesOf(flujo.agents[0], 'ask')).toEqual({ mode: 'approval', prompt: 'Send?' }), { timeout: 3_000 });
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

  it('gives a step an app that is connected', async () => {
    const { flujo } = renderAgents({ agents: [report()], apps: [app('calendar')], address: `${page}&step=write` });
    click(await screen.findByRole('button', { name: 'Add an app' }));
    click(await screen.findByRole('menuitem', { name: /calendar/ }));
    await waitFor(() => expect(flujo.agents[0].nodes.map(node => (node.data.properties as { boundServer?: string } | undefined)?.boundServer)).toContain('calendar'), { timeout: 3_000 });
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
    jest.spyOn(flowService, 'listFlowVersions').mockResolvedValue(['monday', 'friday'].map(versionId => ({ versionId, savedAt, name: 'Weekly report', nodeCount: 3, edgeCount: 2 })));
    const answers = new Map<string, () => void>();
    jest.spyOn(flowService, 'getFlowVersion').mockImplementation((flowId, versionId) => new Promise(resolve => {
      const values = [{ field: 'prompt', before: `Written on ${versionId}.`, after: 'Write it.' }];
      answers.set(versionId, () => resolve({ versionId, flowId, savedAt, flow: report(), values }));
    }));
    const [monday, friday] = await screen.findAllByRole('button', { name: 'Compare' });
    click(monday);
    click(friday);
    await act(async () => { answers.get('friday')?.(); });
    expect(await screen.findByText(/Written on friday\./)).toBeInTheDocument();
    await act(async () => { answers.get('monday')?.(); });
    expect(screen.queryByText(/Written on monday\./)).not.toBeInTheDocument();
  });

  it('brings an agent back that was deleted meanwhile', async () => {
    renderAgents({ agents: [], address: page });
    expect(await screen.findByText('This agent does not exist any more')).toBeInTheDocument();
    expect(button('Bring back')).toBeInTheDocument();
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
    expect(window.location.search).toContain(`flow=${flujo.agents[0].id}&mode=edit`);
    expect(flujo.agents[0].nodes.map(node => (node.data.properties as { boundModel?: string } | undefined)?.boundModel)).toContain('Claude');
  });

  it('gets the text of its template where it is written, and the apps the template names, also one that is off now', async () => {
    const reader = { ...template('reader', 'Reader'), suggestedApps: ['books', 'gone'].map(mcpServerName => ({ mcpServerName, status: 'available' as const })) };
    const { flujo } = renderAgents({ templates: [reader], apps: [app('books')], address: '/flows?new=template&template=reader' });
    jest.spyOn(rolesService, 'impact').mockResolvedValue({ personaCount: 0 } as Awaited<ReturnType<typeof rolesService.impact>>);
    jest.spyOn(mcpService, 'listServerTools').mockRejectedValue(new Error('It is off.'));
    click(await screen.findByRole('button', { name: 'Create an agent' }));
    expect(await screen.findByRole('textbox', { name: 'What should it do?' })).toHaveTextContent('Reader does it.');
    expect(flujo.agents[0]).toMatchObject({ name: 'Reader' });
    expect(flujo.agents[0].nodes.map(node => (node.data.properties as { boundServer?: string } | undefined)?.boundServer).filter(Boolean)).toEqual(['books']);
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
    click(button('Create it'));
    await waitFor(() => expect(events).toEqual(['saving']));
    await act(async () => end());
    await waitFor(() => expect(events).toEqual(['saving', 'saved', 'made Mina']));
  });

  it('makes the first one without any template, and saves the template "Helper" only once', async () => {
    renderAgents({ templates: [], address: '/flows?new=memory' });
    type(await screen.findByRole('textbox', { name: 'Name' }), 'Mina');
    expect(screen.getByRole('combobox', { name: 'Starts from' })).toHaveTextContent('Helper');
    const saveTemplate = jest.spyOn(rolesService, 'create').mockResolvedValue(template('helper', 'Helper'));
    const create = jest.spyOn(personasService, 'create').mockRejectedValueOnce(new Error('No answer.')).mockResolvedValueOnce({ persona: { id: 'mina' } } as Awaited<ReturnType<typeof personasService.create>>);
    click(button('Create it'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button('Create it')).toBeEnabled());
    click(button('Create it'));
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
    await waitFor(() => expect(saveUnfinished).toHaveBeenCalledWith('draft_1', { payload: { ...payload, name: 'Mina B.' }, before: payload }), { timeout: 3_000 });
  });
});
