import { made } from '@/frontend/components/Fleet/api';
import {
  BUILDING_PREFIX, FAILED_VISIBLE_MS, buildingMachine, isBuilding, liveCreations,
} from '@/frontend/components/Fleet/creations';
import { eventMachineId, splitOnName } from '@/frontend/components/Fleet/fleetText';
import { layoutFleet, swarmNodeId } from '@/frontend/components/Fleet/layout';
import { litLinks } from '@/frontend/components/Fleet/map/litLinks';
import { offerSections } from '@/frontend/components/Fleet/offers';
import { chatPath } from '@/frontend/components/Fleet/openMachine';
import { PROBLEM_KEYS, eventLine, problemWords } from '@/frontend/components/Fleet/problemWords';
import { noticeText } from '@/frontend/components/Fleet/sheets/CopyResults';
import { adapterOf, loadLocalItems, type LocalItems } from '@/frontend/components/Fleet/sheets/localItems';
import { secretsToSend, travelsAnything, withoutSecrets } from '@/frontend/components/Fleet/sheets/secretsToSend';
import { translate, type Translator } from '@/frontend/i18n/core';
import type { FleetErrorCode, FleetEvent, FleetProblem } from '@/shared/types/fleet';
import { IDS, fleetFixture } from '../../fixtures/fleet/fleetFixture';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const en: Translator = (key, values) => translate('en', key, values);
const es: Translator = (key, values) => translate('es', key, values);
const fixture = fleetFixture(NOW);

function event(extra: Partial<FleetEvent>): FleetEvent {
  return { id: `e-${Math.random()}`, at: new Date(NOW).toISOString(), kind: 'rpc', text: 'Something happened', ...extra };
}

describe('problems in the person\'s language', () => {
  const refusal: FleetProblem = {
    code: 'PROVIDER_AUTH_REJECTED', message: 'RunPod did not accept this API key.', action: 'Paste a new RunPod key.', detail: '401 Unauthorized', at: new Date(NOW).toISOString(),
  };

  it('has plain words and a next step for every problem code', () => {
    for (const code of Object.keys(PROBLEM_KEYS) as FleetErrorCode[]) {
      for (const locale of ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh-CN'] as const) {
        const message = translate(locale, PROBLEM_KEYS[code].message);
        const action = translate(locale, PROBLEM_KEYS[code].action);
        expect(message).not.toBe(PROBLEM_KEYS[code].message);
        expect(action).not.toBe(PROBLEM_KEYS[code].action);
      }
    }
  });

  it('shows the server\'s own words in English, with its detail behind "Show details"', () => {
    expect(problemWords(refusal, en, 'en')).toEqual({ title: refusal.message, action: refusal.action, details: ['401 Unauthorized'] });
  });

  it('translates by code elsewhere and keeps every server word as a detail', () => {
    const words = problemWords(refusal, es, 'es');
    expect(words.title).toBe(es('fleet.problemCode.PROVIDER_AUTH_REJECTED'));
    expect(words.action).toBe(es('fleet.problemCode.PROVIDER_AUTH_REJECTED.action'));
    expect(words.details).toEqual([refusal.message, refusal.action, refusal.detail]);
  });

  it('shows a problem this page wrote as it is: it is already translated', () => {
    const own = made('INTERNAL', es('fleet.problem.offline'), { detail: 'fetch failed' });
    expect(problemWords(own, es, 'es')).toEqual({ title: es('fleet.problem.offline'), action: undefined, details: ['fetch failed'] });
  });
});

describe('the activity list', () => {
  const names = new Map([[IDS.laptop, 'Travel laptop'], [`${BUILDING_PREFIX}cr-1`, 'Modal helper']]);
  const label = (step: NonNullable<FleetEvent['step']>) => es(`fleet.cloud.step.${step}` as Parameters<Translator>[0]);

  it('keeps the server line in English and writes its own line elsewhere', () => {
    const linked = event({ kind: 'machine.linked', machineId: IDS.laptop, text: 'Connected with Travel laptop' });
    expect(eventLine(linked, 'Travel laptop', en, 'en', label)).toBe('Connected with Travel laptop');
    expect(eventLine(linked, 'Travel laptop', es, 'es', label)).toBe(es('fleet.activity.linked', { name: 'Travel laptop' }));
    const step = event({ kind: 'machine.step', creationId: 'cr-1', step: 'boot', text: 'Waiting for FLUJO' });
    expect(eventLine(step, 'Modal helper', es, 'es', label)).toBe(label('boot'));
    const answered = event({ kind: 'machine.reachable', machineId: IDS.laptop, recoveredFrom: 'slow', text: 'Travel laptop answers again' });
    expect(eventLine(answered, 'Travel laptop', es, 'es', label)).toBe(es('fleet.activity.answersAgain', { name: 'Travel laptop' }));
  });

  it('says what an agent deleted on another machine', () => {
    const deleted = event({ kind: 'change', toMachineId: IDS.laptop, changed: { kind: 'model', what: 'deleted', name: 'My GPT' }, text: 'Deleted the AI model "My GPT" on Travel laptop.' });
    expect(eventLine(deleted, 'Travel laptop', es, 'es', label)).toBe('Eliminado en Travel laptop: Modelo de IA «My GPT»');
  });

  it('says who named a machine and its new name in the person\'s language', () => {
    const byLaptop = event({ kind: 'machine.named', machineId: IDS.laptop, named: { name: 'Build box', of: 'this' }, text: 'Travel laptop named this FLUJO "Build box"' });
    expect(eventLine(byLaptop, 'Travel laptop', es, 'es', label)).toBe(es('fleet.activity.namedBy', { name: 'Travel laptop', newName: 'Build box' }));
    expect(eventLine(byLaptop, 'Travel laptop', es, 'es', label)).toContain('Build box');
    const here = event({ kind: 'machine.named', named: { name: 'Desk', of: 'this' }, text: 'This FLUJO is now called "Desk"' });
    expect(eventLine(here, null, es, 'es', label)).toBe(es('fleet.activity.namedHere', { newName: 'Desk' }));
    const took = event({ kind: 'machine.named', machineId: IDS.laptop, named: { name: 'Build box', of: 'machine' }, text: 'Travel laptop now calls itself "Build box"' });
    expect(eventLine(took, 'Build box', es, 'es', label)).toBe(es('fleet.activity.tookName', { name: 'Build box', newName: 'Build box' }));
    expect(eventLine(took, 'Build box', en, 'en', label)).toBe('Travel laptop now calls itself "Build box"');
  });

  it('names the machine a call went to, the one it came from, or the one being built', () => {
    expect(eventMachineId(event({ kind: 'rpc', toMachineId: IDS.laptop }), names)).toBe(IDS.laptop);
    expect(eventMachineId(event({ kind: 'copy', machineId: IDS.laptop }), names)).toBe(IDS.laptop);
    expect(eventMachineId(event({ kind: 'copy', machineId: IDS.home }), names)).toBeNull();
  });

  it('splits a line around the machine name so the name can be a link', () => {
    expect(splitOnName('Connected with Travel laptop today', 'Travel laptop')).toEqual({ before: 'Connected with ', name: 'Travel laptop', after: ' today' });
    expect(splitOnName('Nothing to see', 'Travel laptop')).toEqual({ before: '', name: null, after: 'Nothing to see' });
    expect(splitOnName('Nothing to see', null)).toEqual({ before: '', name: null, after: 'Nothing to see' });
  });
});

describe('machines being built', () => {
  const creation = fixture.building;

  it('follows live steps past what the server last reported', () => {
    const steps = fixture.createSteps(creation.creationId, 'link');
    const [live] = liveCreations([creation], steps, new Set(), NOW);
    expect(live.step).toBe('link');
    expect(liveCreations([creation], fixture.createSteps('someone-else', 'copy'), new Set(), NOW)[0].step).toBe('boot');
  });

  it('drops a creation once it is done or already on the map, and a failed one after a while', () => {
    expect(liveCreations([creation], fixture.createSteps(creation.creationId, 'done'), new Set(), NOW)).toEqual([]);
    expect(liveCreations([{ ...creation, machineId: IDS.modal }], [], new Set([IDS.modal]), NOW)).toEqual([]);
    const failed = { ...creation, state: 'failed' as const, problem: fixture.runpodRefusal };
    expect(liveCreations([failed], [], new Set(), NOW)).toHaveLength(1);
    expect(liveCreations([failed], [], new Set(), Date.parse(failed.updatedAt) + FAILED_VISIBLE_MS + 1)).toEqual([]);
  });

  it('turns a failed step into a failed creation with its problem', () => {
    const steps = fixture.createSteps(creation.creationId, 'boot');
    const broken = [...steps, { ...steps[2], id: 'broken', problem: fixture.runpodRefusal }];
    expect(liveCreations([creation], broken, new Set(), NOW)[0]).toMatchObject({ state: 'failed', problem: fixture.runpodRefusal });
  });

  it('shows a creation as a machine on the map with no controls yet', () => {
    const machine = buildingMachine(creation, 'Still being built');
    expect(isBuilding(machine)).toBe(true);
    expect(machine).toMatchObject({ machineId: `${BUILDING_PREFIX}${creation.creationId}`, kind: 'modal', state: 'creating', name: 'Modal helper' });
    expect(Object.values(machine.controls).every((control) => !control.available && control.why === 'Still being built')).toBe(true);
    expect(buildingMachine({ ...creation, state: 'failed' }, '').state).toBe('failed');
  });
});

describe('the lines on the map that light up', () => {
  const { thisMachine, machines, swarms } = fixture.overview;
  const layout = layoutFleet(thisMachine, [...machines, buildingMachine(fixture.building, '')], swarms);
  const lit = (extra: Partial<FleetEvent>) => litLinks(event(extra), layout);

  it('are the way to the machine a call went to or came from', () => {
    expect(lit({ kind: 'rpc', machineId: IDS.laptop, toMachineId: IDS.laptop })).toEqual([`link:${IDS.laptop}`]);
    expect(lit({ kind: 'copy', toMachineId: IDS.home })).toEqual([`link:${IDS.home}`]);
    expect(lit({ kind: 'copy', machineId: IDS.home })).toEqual([`link:${IDS.home}`]);
  });

  it('are both ways when a call passes between two other machines through this one', () => {
    expect(lit({ kind: 'rpc', machineId: IDS.laptop, toMachineId: IDS.home }).toSorted()).toEqual([`link:${IDS.home}`, `link:${IDS.laptop}`].toSorted());
  });

  it('go on to the team when it is known', () => {
    expect(lit({ kind: 'swarm', toMachineId: IDS.laptop })).toEqual([`link:${IDS.laptop}`]);
    expect(lit({ kind: 'swarm', toMachineId: IDS.laptop, swarmId: 'team-docs' }).toSorted()).toEqual([`link:${IDS.laptop}`, `tether:${swarmNodeId(IDS.laptop, 'team-docs')}`]);
    expect(lit({ kind: 'swarm', swarmId: 'team-relaunch' })).toEqual([`tether:${swarmNodeId(IDS.studio, 'team-relaunch')}`]);
  });

  it('lead to a machine that is being made on each step, and nowhere for one nobody knows', () => {
    expect(lit({ kind: 'machine.step', creationId: fixture.building.creationId, step: 'boot' })).toEqual([`link:${BUILDING_PREFIX}${fixture.building.creationId}`]);
    expect(lit({ kind: 'machine.step', creationId: 'nobody' })).toEqual([]);
    expect(lit({ kind: 'rpc', toMachineId: 'm_unknown' })).toEqual([]);
    expect(lit({ kind: 'machine.linked', machineId: IDS.laptop })).toEqual([]);
  });
});

describe('copying and using things', () => {
  it('offers an agent with memory once, not the parts it is made of (#1916)', async () => {
    const answers: Record<string, unknown> = {
      '/v1/personas': [{ id: 'persona-ada', name: 'Ada', provisioningState: 'ready' }],
      '/api/flow': [{ id: 'flow-review', name: 'Code reviewer' }, { id: 'flow-core', name: 'Ada Core', personaOwnership: { personaId: 'persona-ada', kind: 'core' } }],
    };
    global.fetch = jest.fn(async (url: string) => ({ ok: true, json: async () => answers[url] ?? [] })) as never;
    const { agents, personas } = await loadLocalItems();
    expect([agents, personas].map((list) => list.map((entry) => entry.label))).toEqual([['Code reviewer'], ['Ada']]);
  });

  const items: LocalItems = {
    models: [{ item: { kind: 'model', id: 'mdl-gpt' }, label: 'GPT 6.1', hint: 'codex-cli' }, { item: { kind: 'model', id: 'mdl-agy' }, label: 'Gemini', hint: 'antigravity-cli' }],
    agents: [{ item: { kind: 'flow', id: 'flow-review' }, label: 'Code reviewer' }],
    personas: [{ item: { kind: 'persona', id: 'persona-ada' }, label: 'Ada' }],
    tools: [{ item: { kind: 'mcp-server', id: 'github' }, label: 'github' }],
    logins: [{ item: { kind: 'login', id: 'codex' }, label: 'Codex (ChatGPT)', hint: 'codex' }],
    settings: [],
    hasAntigravity: true,
    failed: [],
  };

  it('says exactly which keys, passwords and sign-ins would travel', () => {
    const chosen = [{ kind: 'model' as const, id: 'mdl-gpt' }, { kind: 'flow' as const, id: 'flow-review' }, { kind: 'mcp-server' as const, id: 'github' }, { kind: 'login' as const, id: 'codex' }];
    expect(secretsToSend(chosen, items)).toEqual({ models: ['GPT 6.1'], tools: ['github'], logins: ['Codex (ChatGPT)'] });
    expect(travelsAnything(secretsToSend([{ kind: 'flow', id: 'flow-review' }], items))).toBe(false);
    expect(withoutSecrets(chosen).map((item) => item.id)).toEqual(['mdl-gpt', 'flow-review', 'github']);
  });

  it('tells which program drives a model, also when only the provider was saved', () => {
    expect(adapterOf({ provider: 'codex' })).toBe('codex-cli');
    expect(adapterOf({ provider: 'claude-subscription' })).toBe('claude-cli');
    expect(adapterOf({ provider: 'antigravity-cli' })).toBe('antigravity-cli');
    expect(adapterOf({ provider: 'openai', adapter: 'codex-cli' })).toBe('codex-cli');
  });

  it('words a copied Antigravity model\'s notice in the person\'s language', () => {
    const entry = { item: { kind: 'model' as const, id: 'mdl-agy' }, ok: true, notice: 'Antigravity sign-ins are never copied (Google\'s terms). Sign in on that machine.' };
    expect(noticeText(entry, items, en, 'en')).toBe(entry.notice);
    expect(noticeText(entry, items, es, 'es')).toBe(es('fleet.copy.antigravityModelNotice'));
    expect(noticeText({ ...entry, notice: undefined }, items, es, 'es')).toBeUndefined();
  });

  it('lists what a machine shares, defaults first, with tool servers that are off marked', () => {
    const offers = fixture.directory.find((entry) => entry.machineId === IDS.laptop)?.offers;
    const sections = offerSections(offers);
    expect(sections.map((section) => [section.kind, section.offers.map((offer) => offer.name)])).toEqual([
      ['models', ['Claude Opus', 'Qwen 3.5 Coder (local)']],
      ['agents', ['Research assistant']],
      ['tools', ['browser', 'github']],
    ]);
    expect(sections[2].offers.find((offer) => offer.name === 'browser')).toMatchObject({ kind: 'tool-server', off: true });
    expect(offerSections(undefined).every((section) => section.offers.length === 0)).toBe(true);
  });

  it('opens a team\'s chat on the machine that hosts it', () => {
    expect(chatPath('conv 1', 'ws-2')).toBe('/chat?conversation=conv+1&workspace=ws-2');
    expect(chatPath('conv-1')).toBe('/chat?conversation=conv-1');
  });
});
