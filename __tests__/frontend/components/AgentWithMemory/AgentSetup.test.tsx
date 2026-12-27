/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { getModelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { personaSettingsService } from '@/frontend/services/personas/settings';
import type { BehaviorProposalWithOutcome, PersonaAppGrant, PersonaComposition, PersonaVersion } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { agent, openAgent, serve } from './agentPageHarness';

jest.mock('next/navigation', () => jest.requireActual('./addressBar').navigation);
jest.mock('next/link', () => jest.requireActual('./addressBar').linkModule);
jest.mock('@/frontend/components/shared/AllowanceBar', () => ({ __esModule: true, default: () => null }));

const flow = (id: string, name: string) => ({ id, name, nodes: [], edges: [] });
const ready = { state: 'ready' as const, issues: [] };

function composition(part: Partial<PersonaComposition> = {}): PersonaComposition {
  const steps = { mode: 'persona_copy' as const, sharedFlowRef: 'standard', personaFlowRef: 'ada-steps' };
  const ability = (ref: string, name: string) => ({ ref, slotKey: ref, name, order: 0, binding: { mode: 'shared' as const, sharedFlowRef: `flow-${ref}` } });
  const behaviors = [ability('write', 'Write letters'), ability('check', 'Check numbers')];
  return {
    expectedUpdatedAt: 5,
    coreFlowRef: 'ada-steps',
    core: { binding: steps, effectiveFlowRef: 'ada-steps', flow: flow('ada-steps', 'Ada steps'), readiness: ready },
    behaviors,
    behaviorCards: behaviors.map((item) => ({
      ...item, effectiveFlowRef: item.binding.sharedFlowRef, flow: flow(item.binding.sharedFlowRef, `Agent ${item.name}`), readiness: ready,
    })),
    appIssues: [],
    ...part,
  } as unknown as PersonaComposition;
}

const grant: PersonaAppGrant = {
  schemaVersion: 1, id: 'grant-1', personaId: 'ada', mcpServerName: 'mail', enabledTools: ['read'], createdAt: 1, updatedAt: 3,
} as PersonaAppGrant;

function serveSetup(parts: Parameters<typeof serve>[0] = {}, made = composition()) {
  const server = serve(parts);
  jest.spyOn(personasService, 'getComposition').mockResolvedValue(made);
  jest.spyOn(flowService, 'loadFlows').mockResolvedValue([flow('standard', 'Standard agent'), flow('letters', 'Letter agent')] as never);
  jest.spyOn(personaSettingsService, 'options').mockResolvedValue({
    roles: [{ roleVersionId: 'support-v1', name: 'Support' }, { roleVersionId: 'sales-v1', name: 'Sales' }],
    languages: [{ code: 'de', label: 'Deutsch' }],
    lifecycleStates: ['idle', 'sleeping', 'disabled'],
    autonomyLevels: ['locked', 'learn_hints', 'propose_overrides', 'auto_apply_validated'],
    interruptionPolicies: ['queue', 'related_only', 'allow_urgent'],
  });
  jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([
    { name: 'mail', shownName: 'Mail', transport: 'stdio', command: 'mail', enableMcpApps: true },
    { name: 'calendar', shownName: 'Calendar', transport: 'stdio', command: 'calendar' },
  ] as never);
  jest.spyOn(mcpService, 'loadStatuses').mockResolvedValue({ mail: { status: 'disconnected' }, calendar: { status: 'disconnected' } });
  jest.spyOn(mcpService, 'loadUsage').mockResolvedValue({});
  jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: [] });
  jest.spyOn(mcpService, 'listServerResources').mockResolvedValue({ resources: [], resourceTemplates: [] });
  return server;
}
const undo = async () => fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
const choose = async (label: RegExp, option: string | RegExp) => {
  fireEvent.mouseDown(await screen.findByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
};

beforeEach(() => { jest.restoreAllMocks(); });

it('keeps the place of the AI model until it knows which one that is', async () => {
  serveSetup();
  jest.spyOn(personasService, 'getComposition').mockReturnValue(new Promise(() => undefined));
  await openAgent('?area=setup');
  const field = screen.getByRole('combobox', { name: 'AI model' });
  expect(field).toBeDisabled();
  expect(field.compareDocumentPosition(screen.getByRole('textbox', { name: 'Name' }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it('saves name, purpose and choices by themselves', async () => {
  serveSetup();
  const update = jest.spyOn(personasService, 'update').mockResolvedValue(agent());
  await openAgent('?area=setup');
  const name = screen.getByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: ' ' } });
  fireEvent.blur(name);
  expect(screen.getByText('It needs a name.')).toBeInTheDocument();
  fireEvent.change(name, { target: { value: 'Grace' } });
  fireEvent.blur(name);
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', { name: 'Grace' }));
  expect(update).toHaveBeenCalledTimes(1);

  await choose(/What it may learn/, 'Nothing by itself');
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', { autonomyLevel: 'locked' }));
  await choose(/Is it there for work/, /^Paused/);
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', { lifecycleState: 'sleeping' }));
});

it('changes the template against the newest state of the agent', async () => {
  const server = serveSetup();
  const update = jest.spyOn(personasService, 'update').mockResolvedValue(agent());
  await openAgent('?area=setup');
  server.detail = { ...server.detail, persona: agent({ updatedAt: 42 }) };
  await choose(/^Template/, 'Sales');
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', { roleVersionId: 'sales-v1' }));
});

it('opens an old address at the abilities', async () => {
  serveSetup();
  const scroll = jest.fn();
  Element.prototype.scrollIntoView = scroll;
  await openAgent('?area=setup&section=behaviors');
  await waitFor(() => expect(scroll).toHaveBeenCalled());
  expect(screen.getByRole('region', { name: 'Abilities' })).toHaveFocus();
});

it('removes an ability at once and puts it back where it stood', async () => {
  serveSetup();
  const update = jest.spyOn(personasService, 'updateComposition').mockImplementation(async (_agent, input) => {
    const next = composition();
    const kept = new Set(input.behaviors!.map(({ ref }) => ref));
    const made = { ...next, behaviors: next.behaviors.filter(({ ref }) => kept.has(ref)), behaviorCards: next.behaviorCards.filter(({ ref }) => kept.has(ref)) };
    jest.mocked(personasService.getComposition).mockResolvedValue(made);
    return made;
  });
  await openAgent('?area=setup');
  fireEvent.click(await screen.findByRole('button', { name: 'More for Write letters' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
  expect(await screen.findByText('“Write letters” was removed')).toBeInTheDocument();
  await undo();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls[1][1].behaviors?.map(({ ref, order }) => [ref, order])).toEqual([['write', 0], ['check', 1]]);
});

it('takes another agent for its steps, and Undo goes back to its own copy', async () => {
  serveSetup();
  const update = jest.spyOn(personasService, 'updateComposition').mockResolvedValue(composition());
  await openAgent('?area=setup');
  fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
  const sheet = await screen.findByRole('dialog', { name: 'Choose an agent' });
  fireEvent.change(within(sheet).getByRole('searchbox', { name: 'Search agents' }), { target: { value: 'letter' } });
  expect(within(sheet).queryByText('Standard agent')).not.toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Use Letter agent' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', {
    expectedUpdatedAt: 5, coreBinding: { mode: 'shared', sharedFlowRef: 'letters' },
  }));
  await undo();
  await waitFor(() => expect(update).toHaveBeenLastCalledWith('ada', {
    expectedUpdatedAt: 5, coreBinding: { mode: 'persona_copy', sharedFlowRef: 'standard', personaFlowRef: 'ada-steps' },
  }));
});

it('offers the way back to a shared agent only while there is one, and tells agents with the same name apart', async () => {
  serveSetup();
  const more = async () => fireEvent.click(await screen.findByRole('button', { name: /^More for .*steps/i }));
  const view = await openAgent('?area=setup');
  await more();
  expect(await screen.findByRole('menuitem', { name: 'Back to the shared agent' })).toBeInTheDocument();
  view.unmount();

  jest.mocked(flowService.loadFlows).mockResolvedValue([flow('a', 'Letters'), flow('b', 'Letters')] as never);
  await openAgent('?area=setup');
  await more();
  expect(await screen.findByRole('menuitem', { name: 'Open the steps' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Back to the shared agent' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Change', hidden: true }));
  const sheet = await screen.findByRole('dialog', { name: 'Choose an agent' });
  expect(new Set(within(sheet).getAllByRole('button', { name: /^Use Letters/ }).map((button) => button.getAttribute('aria-label'))).size).toBe(2);
});

it('adds an ability as an own copy, and renames one in place', async () => {
  serveSetup();
  const add = jest.spyOn(personasService, 'addBehavior').mockResolvedValue(composition());
  const update = jest.spyOn(personasService, 'updateComposition').mockResolvedValue(composition());
  await openAgent('?area=setup');
  fireEvent.click(await screen.findByRole('button', { name: 'Add ability' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Own copy of Letter agent' }));
  await waitFor(() => expect(add).toHaveBeenCalledWith('ada', { expectedUpdatedAt: 5, sourceFlowRef: 'letters', mode: 'persona_copy' }));

  fireEvent.click(await screen.findByRole('button', { name: /^Check numbers/ }));
  const name = within(await screen.findByRole('dialog', { name: 'Check numbers' })).getByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'Count' } });
  fireEvent.blur(name);
  await waitFor(() => expect(update).toHaveBeenCalled());
  expect(update.mock.calls[0][1].behaviors?.map((item) => item.name)).toEqual(['Write letters', 'Count']);
});

it('says what to repair when an ability cannot run', async () => {
  const broken = composition();
  broken.behaviorCards[0].readiness = { state: 'invalid', issues: ['Step "Answer" has no AI model.'] };
  serveSetup({}, broken);
  await openAgent('?area=setup');
  fireEvent.click(await screen.findByRole('button', { name: /Write letters.*Needs a repair/ }));
  const sheet = await screen.findByRole('dialog', { name: 'Write letters' });
  expect(sheet).toHaveTextContent('Open its steps and check the AI model and the apps.');
  fireEvent.click(within(sheet).getByRole('button', { name: 'Details' }));
  expect(sheet).toHaveTextContent('Step "Answer" has no AI model.');
  expect(within(sheet).getByRole('link', { name: 'Open the steps' })).toHaveAttribute('href', expect.stringContaining('flow=flow-write'));
});

it('adds, swaps and removes apps, and an app comes back with the tools it had', async () => {
  serveSetup({ detail: { appGrants: [grant] } });
  const add = jest.spyOn(personasService, 'grantApp').mockResolvedValue(grant);
  const change = jest.spyOn(personasService, 'changeApp').mockResolvedValue(grant);
  const revoke = jest.spyOn(personasService, 'revokeApp').mockResolvedValue(undefined);
  await openAgent('?area=setup');
  const apps = screen.getByRole('region', { name: 'Apps' });
  expect(apps).toHaveTextContent('May use 1 tool');

  fireEvent.click(within(apps).getByRole('button', { name: 'Add app' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Calendar' }));
  await waitFor(() => expect(add).toHaveBeenCalledWith('ada', { mcpServerName: 'calendar' }));

  fireEvent.click(await within(apps).findByRole('button', { name: 'More for Mail' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Use another app instead' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Calendar' }));
  await waitFor(() => expect(change).toHaveBeenCalledWith('ada', 'grant-1', { mcpServerName: 'calendar' }));

  fireEvent.click(await within(apps).findByRole('button', { name: 'More for Mail' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('ada', 'grant-1'));
  const removed = (await screen.findByText('“Mail” was removed')).closest('[class*="MuiSnackbar"], li, div')!;
  fireEvent.click(within(removed.parentElement as HTMLElement).getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(add).toHaveBeenLastCalledWith('ada', { mcpServerName: 'mail', enabledTools: ['read'], toolParameterPresets: undefined }));
});

it('says in the language of the page why an app does not work', async () => {
  serveSetup({ detail: { appGrants: [grant] } });
  jest.mocked(mcpService.loadStatuses).mockResolvedValue({ mail: { status: 'error', message: 'MCP error -32001: Request timed out' } } as never);
  await openAgent('?area=setup');
  expect(await screen.findByText(/did not answer in time/)).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent('-32001');
});

it('asks an app what it can do only when its tools are opened, and shows its views there', async () => {
  serveSetup({ detail: { appGrants: [grant] } });
  jest.mocked(mcpService.listServerResources).mockResolvedValue({
    resources: [{ uri: 'ui://inbox', name: 'Inbox', mimeType: 'text/html;profile=mcp-app' }], resourceTemplates: [],
  });
  const launch = jest.spyOn(personasService, 'authorizeAppLaunch').mockResolvedValue({ mcpServerName: 'mail', uri: 'ui://inbox' } as never);
  await openAgent('?area=setup');
  fireEvent.click(await screen.findByRole('button', { name: 'Add app' }));
  await screen.findByRole('button', { name: 'Calendar' });
  expect(mcpService.listServerTools).not.toHaveBeenCalled();
  expect(mcpService.listServerResources).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Add app' }), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(await screen.findByRole('button', { name: /^Mail/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open Inbox' }));
  await waitFor(() => expect(launch).toHaveBeenCalledWith('ada', 'grant-1', 'ui://inbox'));
  expect(new Set(jest.mocked(mcpService.listServerTools).mock.calls.map(([name]) => name))).toEqual(new Set(['mail']));
});

it('tells which tools it started from, so what another window changed meanwhile stays', async () => {
  const { enabledTools: _, ...allTools } = grant;
  serveSetup({ detail: { appGrants: [allTools] } });
  jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: [
    { name: 'read', description: 'Reads', inputSchema: { type: 'object' } }, { name: 'send', description: 'Sends', inputSchema: { type: 'object' } },
  ] } as never);
  const change = jest.spyOn(personasService, 'changeApp').mockResolvedValue(grant);
  await openAgent('?area=setup');
  fireEvent.click(await screen.findByRole('button', { name: 'More for Mail' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'What it may do in it' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Allow none' }));
  await waitFor(() => expect(change).toHaveBeenCalledWith('ada', 'grant-1', {
    mcpServerName: 'mail', enabledTools: [], toolParameterPresets: {}, before: { enabledTools: ['read', 'send'], toolParameterPresets: {} },
  }), { timeout: 3_000 });
});

it('keeps a refused suggestion usable, and the refusal can be undone', async () => {
  const suggestion = {
    id: 's1', behaviorId: 'write', slotKey: 'write', rationale: 'Shorter letters', evidenceRefs: [], validation: { errorCount: 0, issues: [] },
    evalResults: [{ passed: true }], status: 'awaiting_approval', updatedAt: 1,
  } as unknown as BehaviorProposalWithOutcome;
  serveSetup();
  jest.mocked(personasService.improvements).mockResolvedValue([suggestion]);
  jest.spyOn(personasService, 'rejectImprovement').mockImplementation(async () => {
    jest.mocked(personasService.improvements).mockResolvedValue([{ ...suggestion, status: 'rejected' }]);
    return suggestion;
  });
  const reopen = jest.spyOn(personasService, 'reopenImprovement').mockResolvedValue(suggestion);
  const use = jest.spyOn(personasService, 'applyImprovement').mockResolvedValue(suggestion);
  await openAgent('?area=improvements');
  fireEvent.click(await screen.findByRole('button', { name: 'No, thanks' }));
  await undo();
  await waitFor(() => expect(reopen).toHaveBeenCalledWith('ada', 's1'));
  fireEvent.click(await screen.findByRole('button', { name: 'Use it' }));
  await waitFor(() => expect(use).toHaveBeenCalledWith('ada', 's1'));
});

it('has an address for what is open, so Back closes it, and takes more than 64 abilities', async () => {
  const many = composition();
  serveSetup({}, { ...many, behaviors: Array.from({ length: 64 }, () => many.behaviors[0]) });
  await openAgent('?area=setup');
  fireEvent.click(await screen.findByRole('button', { name: /^Check numbers/ }));
  await screen.findByRole('dialog', { name: 'Check numbers' });
  expect(window.location.search).toContain('section=check');
  act(() => window.history.pushState(null, '', '/personas/ada?area=setup'));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'Add ability' })).toBeEnabled();
});

it('uses a suggestion, goes back again, and puts one into the template', async () => {
  const suggestion = {
    id: 's1', behaviorId: 'write', slotKey: 'write', rationale: 'Letters were too long.', changeSummary: 'Writes shorter letters',
    evidenceRefs: [{ kind: 'user_statement', id: 'x', observedAt: 1 }], validation: { errorCount: 0, issues: [] },
    evalResults: [{ passed: true }], status: 'awaiting_approval', updatedAt: 1,
  } as unknown as BehaviorProposalWithOutcome;
  serveSetup();
  jest.mocked(personasService.improvements).mockResolvedValue([suggestion]);
  const use = jest.spyOn(personasService, 'applyImprovement').mockImplementation(async () => {
    jest.mocked(personasService.improvements).mockResolvedValue([{ ...suggestion, status: 'activated' }]);
    return suggestion;
  });
  const back = jest.spyOn(personasService, 'undoImprovement').mockResolvedValue(suggestion);
  const share = jest.spyOn(personasService, 'promoteImprovement').mockResolvedValue({ proposal: suggestion } as never);
  await openAgent('?area=improvements');
  expect(await screen.findByRole('heading', { name: 'Writes shorter letters' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Use it' }));
  await waitFor(() => expect(use).toHaveBeenCalledWith('ada', 's1'));
  await undo();
  await waitFor(() => expect(back).toHaveBeenCalledWith('ada', 's1'));

  fireEvent.click(await screen.findByRole('button', { name: 'Put it into the template' }));
  const sheet = await screen.findByRole('dialog', { name: 'Put it into the template' });
  fireEvent.change(within(sheet).getByRole('textbox', { name: /Why is this better/ }), { target: { value: 'Shorter is better' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save the new version' }));
  await waitFor(() => expect(share).toHaveBeenCalledWith('ada', 's1', { confirmation: 'PROMOTE', migrationNotes: 'Shorter is better' }));
});

it('shows what was there before each change, brings it back, and undoes that', async () => {
  serveSetup();
  const earlier: PersonaVersion = { id: 'old', changedAt: Date.UTC(2026, 11, 24, 10), fields: [{ field: 'mission', text: 'Answer calls' }] };
  const list = jest.spyOn(personasService, 'versions')
    .mockResolvedValue({ versions: [{ ...earlier, changedBy: 'Mario' }], older: null });
  const restore = jest.spyOn(personasService, 'restoreVersion').mockImplementation(async () => {
    list.mockResolvedValue({ versions: [{ ...earlier, id: 'replaced', fields: [{ field: 'mission', text: 'Answer mail' }] }, earlier], older: null });
  });
  await openAgent('?area=setup');
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Versions' }));
  expect(await screen.findByText('Answer calls')).toBeInTheDocument();
  expect(screen.getByText(/then changed by Mario$/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
  await waitFor(() => expect(restore).toHaveBeenCalledWith('ada', 'old', undefined));
  await undo();
  await waitFor(() => expect(restore).toHaveBeenLastCalledWith('ada', 'replaced', undefined));
});

describe('its AI', () => {
  const withAi = (id: string, ai: string, instructions = '') => ({
    ...flow(id, id),
    nodes: ['first', 'second'].map((step) => ({ id: `${id}-${step}`, type: 'process', position: { x: 0, y: 0 }, data: { label: step, type: 'process', properties: { boundModel: ai, promptTemplate: instructions } } })),
  }) as unknown as Flow;
  const model = (id: string) => ({ id, name: id, displayName: id }) as Model;
  const aiOf = (saved: Flow) => saved.nodes.map(({ data }) => data.properties?.boundModel);

  function serveWithAis() {
    const flows = new Map([withAi('ada-steps', 'Claude'), withAi('flow-write', 'Claude'), withAi('flow-check', 'Qwen')].map((one) => [one.id, one]));
    const made = () => {
      const now = composition();
      return { ...now, core: { ...now.core!, flow: flows.get('ada-steps') }, behaviorCards: now.behaviorCards.map((card) => ({ ...card, ...bound.get(card.ref), flow: flows.get(bound.get(card.ref)?.effectiveFlowRef ?? card.effectiveFlowRef) })) } as PersonaComposition;
    };
    const bound = new Map<string, Pick<PersonaComposition['behaviorCards'][number], 'effectiveFlowRef' | 'binding'>>();
    serveSetup();
    jest.spyOn(getModelService(), 'loadModels').mockResolvedValue([model('Claude'), model('Qwen'), model('Gemma')]);
    jest.mocked(personasService.getComposition).mockImplementation(async () => made());
    const copy = jest.spyOn(personasService, 'copyCompositionFlow').mockImplementation(async (_agent, { sourceFlowRef, behaviorRef }) => {
      flows.set(`own-${sourceFlowRef}`, { ...flows.get(sourceFlowRef)!, id: `own-${sourceFlowRef}` });
      bound.set(behaviorRef!, { effectiveFlowRef: `own-${sourceFlowRef}`, binding: { mode: 'persona_copy', sharedFlowRef: sourceFlowRef, personaFlowRef: `own-${sourceFlowRef}` } });
      return { composition: made() } as never;
    });
    jest.spyOn(flowService, 'readFlow').mockImplementation(async (id) => flows.get(id) ?? null);
    jest.spyOn(flowService, 'saveChanges').mockImplementation(async (_before, mine) => { flows.set(mine.id, mine); return mine; });
    return { flows, copy };
  }

  it('changes all steps that use the same one, leaves what others use as it is, and undoes it', async () => {
    const { flows, copy } = serveWithAis();
    await openAgent('?area=setup');
    expect(await screen.findByText('Claude and Qwen')).toBeInTheDocument();
    const fields = await screen.findAllByRole('combobox', { name: /^AI model/ });
    expect(fields).toHaveLength(2);
    expect(screen.getByText('For 4 steps')).toBeInTheDocument();
    fireEvent.mouseDown(fields[0]);
    fireEvent.click(await screen.findByRole('option', { name: /^Gemma/ }));
    expect(await screen.findByText('AI model changed')).toBeInTheDocument();
    expect(aiOf(flows.get('ada-steps')!)).toEqual(['Gemma', 'Gemma']);
    expect(aiOf(flows.get('own-flow-write')!)).toEqual(['Gemma', 'Gemma']);
    expect(aiOf(flows.get('flow-write')!)).toEqual(['Claude', 'Claude']);
    expect(aiOf(flows.get('flow-check')!)).toEqual(['Qwen', 'Qwen']);
    expect(copy).toHaveBeenCalledTimes(1);
    await undo();
    await waitFor(() => expect(aiOf(flows.get('ada-steps')!)).toEqual(['Claude', 'Claude']));
    await waitFor(() => expect(aiOf(flows.get('own-flow-write')!)).toEqual(['Claude', 'Claude']));
  });
});
