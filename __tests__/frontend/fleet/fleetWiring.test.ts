import { made } from '@/frontend/components/Fleet/api';
import { adapterOf, loadLocalItems } from '@/frontend/components/Fleet/CopyPicker';
import { noticeText } from '@/frontend/components/Fleet/CopyDialog';
import {
  BUILDING_PREFIX, FAILED_VISIBLE_MS, buildingMachine, buildingPollNeeded, isBuilding, liveCreations, withBuilding,
} from '@/frontend/components/Fleet/creations';
import { eventMachineId, eventMachineName, machineSubtitle, splitOnName } from '@/frontend/components/Fleet/fleetText';
import { layoutFleet, swarmNodeId } from '@/frontend/components/Fleet/layout';
import { buildProgress, progressArc, ringLabelPoint, wakeBrightness, wakeRipples } from '@/frontend/components/Fleet/mapMotion';
import { toolStatusKey } from '@/frontend/components/Fleet/MachineResources';
import { chatPath } from '@/frontend/components/Fleet/openMachine';
import { PROBLEM_KEYS, eventLine, problemWords } from '@/frontend/components/Fleet/problemWords';
import { PULSE_MS, pulsesFor } from '@/frontend/components/Fleet/pulses';
import { secretsToSend, travelsAnything, withoutSecrets } from '@/frontend/components/Fleet/SecretsConfirm';
import { offerSections } from '@/frontend/components/Fleet/UseHereDialog';
import type { LocalItems } from '@/frontend/components/Fleet/CopyPicker';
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
    const linked = event({ kind: 'machine.linked', machineId: IDS.laptop, text: 'Linked with Travel laptop' });
    expect(eventLine(linked, 'Travel laptop', en, 'en', label)).toBe('Linked with Travel laptop');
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
    expect(eventMachineName(event({ kind: 'machine.step', creationId: 'cr-1' }), names)).toBe('Modal helper');
    expect(eventMachineId(event({ kind: 'copy', machineId: IDS.home }), names)).toBeNull();
  });

  it('splits a line around the machine name so the name can be a link', () => {
    expect(splitOnName('Linked with Travel laptop today', 'Travel laptop')).toEqual({ before: 'Linked with ', name: 'Travel laptop', after: ' today' });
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
    expect(machineSubtitle(machine, en)).toBe(en('fleet.map.buildingStep', { step: en('fleet.cloud.step.boot') }));
  });

  it('adds building machines to the overview, and lays them out with a link to pulse along', () => {
    expect(withBuilding(fixture.overview, [])).toBe(fixture.overview);
    const overview = withBuilding(fixture.overview, [buildingMachine(creation, '')]);
    expect(overview.machines).toHaveLength(fixture.overview.machines.length + 1);
    const layout = layoutFleet(overview.thisMachine, overview.machines, overview.swarms);
    expect(layout.links.some((link) => link.id === `link:${BUILDING_PREFIX}${creation.creationId}`)).toBe(true);
  });

  it('keeps asking while one is running or a live step names one it has not heard of', () => {
    expect(buildingPollNeeded({ creations: [creation] }, [], new Set(), new Set())).toBe(true);
    expect(buildingPollNeeded({ creations: [] }, [], new Set(), new Set())).toBe(false);
    expect(buildingPollNeeded({ creations: [] }, [], new Set(), new Set(['cr-new']))).toBe(true);
    expect(buildingPollNeeded(null, [], new Set(), new Set())).toBe(false);
    expect(buildingPollNeeded({ creations: [{ ...creation, state: 'failed' }] }, [], new Set(), new Set())).toBe(false);
  });
});

describe('pulses on the map', () => {
  const overview = withBuilding(fixture.overview, [buildingMachine(fixture.building, '')]);
  const layout = layoutFleet(overview.thisMachine, overview.machines, overview.swarms);
  const ids = (pulses: ReturnType<typeof pulsesFor>) => pulses.map((pulse) => `${pulse.linkId}${pulse.reverse ? ' <-' : ' ->'}`);

  it('runs a call out to the machine it went to, and back from one that called in', () => {
    expect(ids(pulsesFor(event({ kind: 'rpc', machineId: IDS.laptop, toMachineId: IDS.laptop }), layout, 0))).toEqual([`link:${IDS.laptop} ->`]);
    expect(ids(pulsesFor(event({ kind: 'copy', toMachineId: IDS.home }), layout, 0))).toEqual([`link:${IDS.home} ->`]);
    expect(ids(pulsesFor(event({ kind: 'copy', machineId: IDS.home }), layout, 0))).toEqual([`link:${IDS.home} <-`]);
  });

  it('passes a call between two other machines through this one, the second leg a little later', () => {
    const pulses = pulsesFor(event({ kind: 'rpc', machineId: IDS.laptop, toMachineId: IDS.home }), layout, 100);
    expect(ids(pulses)).toEqual([`link:${IDS.laptop} <-`, `link:${IDS.home} ->`]);
    expect(pulses[1].startedAt).toBeGreaterThan(pulses[0].startedAt);
    expect(pulses[0].duration).toBe(PULSE_MS);
  });

  it('sends a swarm command out to its machine, then on to the swarm when it is known', () => {
    expect(ids(pulsesFor(event({ kind: 'swarm', toMachineId: IDS.laptop }), layout, 0))).toEqual([`link:${IDS.laptop} ->`]);
    expect(ids(pulsesFor(event({ kind: 'swarm', toMachineId: IDS.laptop, swarmId: 'team-docs' }), layout, 0)))
      .toEqual([`link:${IDS.laptop} ->`, `tether:${swarmNodeId(IDS.laptop, 'team-docs')} ->`]);
    expect(ids(pulsesFor(event({ kind: 'swarm', swarmId: 'team-relaunch' }), layout, 0))).toEqual([`tether:${swarmNodeId(IDS.studio, 'team-relaunch')} ->`]);
  });

  it('pulses out to a machine being built on each step, and ignores unknown machines', () => {
    expect(ids(pulsesFor(event({ kind: 'machine.step', creationId: fixture.building.creationId, step: 'boot' }), layout, 0)))
      .toEqual([`link:${BUILDING_PREFIX}${fixture.building.creationId} ->`]);
    expect(pulsesFor(event({ kind: 'machine.step', creationId: 'nobody' }), layout, 0)).toEqual([]);
    expect(pulsesFor(event({ kind: 'rpc', toMachineId: 'm_unknown' }), layout, 0)).toEqual([]);
    expect(pulsesFor(event({ kind: 'machine.linked', machineId: IDS.laptop }), layout, 0)).toEqual([]);
  });
});

describe('map motion', () => {
  it('lets rings drift out and fade while a machine wakes, and holds still when asked', () => {
    for (let time = 0; time < 6_000; time += 150) {
      for (const ripple of wakeRipples(time, false)) {
        expect(ripple.scale).toBeGreaterThanOrEqual(1.15);
        expect(ripple.scale).toBeLessThanOrEqual(2.25);
        expect(ripple.alpha).toBeGreaterThanOrEqual(0);
        expect(ripple.alpha).toBeLessThanOrEqual(0.5);
      }
      const glow = wakeBrightness(time, false);
      expect(glow).toBeGreaterThanOrEqual(0.7);
      expect(glow).toBeLessThanOrEqual(1);
    }
    expect(wakeRipples(1234, true)).toEqual(wakeRipples(9876, true));
    expect(wakeBrightness(1234, true)).toBe(wakeBrightness(9876, true));
  });

  it('fills the building ring step by step, from the top', () => {
    expect(buildProgress('prepare')).toBeCloseTo(1 / 6);
    expect(buildProgress('done')).toBe(1);
    expect(progressArc(0)).toEqual({ start: -Math.PI / 2, end: -Math.PI / 2 });
    expect(progressArc(2).end).toBeCloseTo(Math.PI * 1.5);
  });

  it('keeps a ring\'s name tag on the map when its usual place is off the edge', () => {
    const tag = { width: 100, height: 18 };
    const wide = { width: 1000, height: 800 };
    expect(ringLabelPoint({ x: 500, y: 400 }, 200, Math.PI, tag, wide)).toEqual({ x: 300, y: expect.closeTo(400) });
    const phone = { width: 380, height: 600 };
    const moved = ringLabelPoint({ x: 190, y: 300 }, 200, Math.PI, tag, phone);
    expect(moved.x - tag.width / 2).toBeGreaterThanOrEqual(6);
    expect(Math.hypot(moved.x - 190, moved.y - 300)).toBeCloseTo(200);
    expect(ringLabelPoint({ x: 0, y: 0 }, 5000, 0, tag, phone)).toEqual({ x: 5000, y: 0 });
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

  it('says whether a tool server is running, switched off or stopped', () => {
    expect(toolStatusKey('connected')).toBe('fleet.resources.running');
    expect(toolStatusKey('disabled')).toBe('fleet.resources.toolOff');
    expect(toolStatusKey('stopped')).toBe('fleet.resources.toolStopped');
  });
});
