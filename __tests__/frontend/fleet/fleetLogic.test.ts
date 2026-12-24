import { FLEET_API, fleetRequest, problemFromAnswer } from '@/frontend/components/Fleet/api';
import {
  applyCreationView, applyStepEvent, defaultSize, FALLBACK_SIZES, NO_PROGRESS, sameSize, stepStatuses,
} from '@/frontend/components/Fleet/cloudSteps';
import { fingerprintWords } from '@/frontend/components/Fleet/FingerprintWords';
import {
  controlWhy, formatCost, formatSize, isOlderVersion, kindName, lastUsedAddress, machineSubtitle, powerText, PROVIDER_NAMES, relativeTime, roleName,
  swarmState,
} from '@/frontend/components/Fleet/fleetText';
import { defaultTeam, teamFormProblems, teamStartRequest } from '@/frontend/components/Fleet/teamForm';
import { clampIdleMinutes, typedIdleMinutes } from '@/frontend/components/Fleet/MachineDialogs';
import { runpodStorage } from '@/frontend/components/Fleet/CloudPane';
import { countdownText } from '@/frontend/components/Fleet/InvitePane';
import { mergeEvents, parseFleetEvent, reconnectDelayMs } from '@/frontend/components/Fleet/useFleetOverview';
import { translate, type Translator } from '@/frontend/i18n/core';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { FLEET_INVITE_PREFIX, parseFleetInviteLink, type FleetEvent } from '@/shared/types/fleet';
import { FIXTURE_INVITE_LINK, FIXTURE_INVITE_PAYLOAD, IDS, fleetFixture } from '../../fixtures/fleet/fleetFixture';

const t: Translator = (key, values) => translate('en', key, values);
const NOW = Date.parse('2026-12-20T12:00:00.000Z');

function event(id: string, at: string, extra: Partial<FleetEvent> = {}): FleetEvent {
  return { id, at, kind: 'rpc', text: id, ...extra };
}

describe('machine panel words', () => {
  it('knows when a machine runs an older FLUJO than this one', () => {
    expect(isOlderVersion('3.50.3', '3.51.0')).toBe(true);
    expect(isOlderVersion('3.51.0', '3.51.0')).toBe(false);
    expect(isOlderVersion('3.52.0', '3.51.9')).toBe(false);
    expect(isOlderVersion('3.9.0', '3.10.0')).toBe(true);
    expect(isOlderVersion('dev', '3.51.0')).toBe(false);
    expect(isOlderVersion(undefined, '3.51.0')).toBe(false);
  });

  it('names the address a call went through last', () => {
    expect(lastUsedAddress([
      { address: 'a', kind: 'public', state: 'verified', answeredAt: '2026-12-20T10:00:00.000Z' },
      { address: 'b', kind: 'network', state: 'verified', answeredAt: '2026-12-20T11:00:00.000Z' },
      { address: 'c', kind: 'tailnet', state: 'unchecked' },
    ])).toBe('b');
    expect(lastUsedAddress([{ address: 'c', kind: 'tailnet', state: 'unchecked' }])).toBeNull();
  });

  it('checks a team the way the team\'s machine does', () => {
    expect(teamFormProblems(defaultTeam())).toEqual([]);
    const [lead, builder, reviewer] = defaultTeam();
    expect(teamFormProblems([{ ...lead, name: 'Lead' }, builder, reviewer]).map((entry) => entry.key)).toEqual(['fleet.team.boardName']);
    expect(teamFormProblems([lead, { ...builder, name: 'Ada' }, reviewer]).map((entry) => entry.key)).toEqual(['fleet.team.sameName']);
    expect(teamFormProblems([lead, { ...builder, name: 'two words' }, reviewer]).map((entry) => entry.key)).toEqual(['fleet.team.badName']);
    expect(teamFormProblems([lead, { ...builder, name: ' ' }, reviewer]).map((entry) => entry.key)).toEqual(['fleet.team.noName']);
    expect(teamFormProblems([lead, { ...builder, role: 'reviewer' }, reviewer]).map((entry) => entry.key)).toEqual(['fleet.team.oneBuilder', 'fleet.team.oneReviewer']);
    expect(teamFormProblems([builder, reviewer]).map((entry) => entry.key)).toEqual(['fleet.team.oneLead']);
    expect(teamStartRequest('  Ship it ', [{ ...lead, name: ' Ada ', model: 'mdl-opus' }, builder])).toEqual({
      goal: 'Ship it', members: [{ name: 'Ada', role: 'lead', model: 'mdl-opus' }, { name: 'Linus', role: 'builder' }],
    });
  });

  it('keeps idle minutes as typed and settles them when the field is left', () => {
    expect(typedIdleMinutes('')).toBeNull();
    expect(typedIdleMinutes('3')).toBe(3);
    expect(typedIdleMinutes('0')).toBeNull();
    expect(typedIdleMinutes('5000')).toBeNull();
    expect(clampIdleMinutes('', 15)).toBe(15);
    expect(clampIdleMinutes('0', 15)).toBe(1);
    expect(clampIdleMinutes('5000', 15)).toBe(1440);
  });

  it('keeps RunPod data on a network volume unless a GPU size keeps it on its own disk', () => {
    const cpu = { cpus: 4, memoryGb: 16, diskGb: 40 };
    const gpu = { ...cpu, gpu: 'NVIDIA RTX A5000' };
    expect(runpodStorage(cpu, null)).toBe('network-volume');
    expect(runpodStorage(cpu, 'machine-disk')).toBe('network-volume');
    expect(runpodStorage(gpu, null)).toBe('machine-disk');
    expect(runpodStorage(gpu, 'network-volume')).toBe('network-volume');
  });
});

describe('invite links', () => {
  it('reads a link the way core writes it', () => {
    expect(FIXTURE_INVITE_LINK.startsWith(FLEET_INVITE_PREFIX)).toBe(true);
    expect(parseFleetInviteLink(FIXTURE_INVITE_LINK)).toEqual(FIXTURE_INVITE_PAYLOAD);
  });

  it('ignores the text, spaces and line breaks around a pasted link', () => {
    const half = Math.floor(FIXTURE_INVITE_LINK.length / 2);
    const pasted = `Here is my link:\n  ${FIXTURE_INVITE_LINK.slice(0, half)}\n${FIXTURE_INVITE_LINK.slice(half)}  `;
    expect(parseFleetInviteLink(pasted)).toEqual(FIXTURE_INVITE_PAYLOAD);
  });

  it('refuses text that is not a whole invite', () => {
    expect(parseFleetInviteLink('')).toBeNull();
    expect(parseFleetInviteLink('https://example.test/invite')).toBeNull();
    expect(parseFleetInviteLink(`${FLEET_INVITE_PREFIX}not-json`)).toBeNull();
    expect(parseFleetInviteLink(`${FLEET_INVITE_PREFIX}${Buffer.from('{"machineId":"m"}').toString('base64url')}`)).toBeNull();
    expect(parseFleetInviteLink(`${FLEET_INVITE_PREFIX}${Buffer.from('{"machineId":"m","code":"c","address":7}').toString('base64url')}`)).toBeNull();
  });
});

describe('the live stream', () => {
  it('waits longer after each failure, up to 30 seconds', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(reconnectDelayMs)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    expect(reconnectDelayMs(-3)).toBe(1000);
  });

  it('keeps every event once, oldest first', () => {
    const a = event('a', '2026-12-20T10:00:00.000Z');
    const b = event('b', '2026-12-20T11:00:00.000Z');
    const c = event('c', '2026-12-20T09:00:00.000Z');
    expect(mergeEvents([a, b], [b, c]).map((entry) => entry.id)).toEqual(['c', 'a', 'b']);
  });

  it('reads an event and refuses anything else', () => {
    const sent = event('e1', '2026-12-20T10:00:00.000Z', { kind: 'swarm', swarmId: 's1', machineId: 'm1' });
    expect(parseFleetEvent(JSON.stringify(sent))).toEqual(sent);
    expect(parseFleetEvent('not json')).toBeNull();
    expect(parseFleetEvent(JSON.stringify({ id: 'x' }))).toBeNull();
    expect(parseFleetEvent(42)).toBeNull();
  });
});

describe('cloud machine progress', () => {
  const fixture = fleetFixture(NOW);

  it('follows only its own creation', () => {
    let progress = NO_PROGRESS;
    for (const step of fixture.createSteps('cr-1', 'boot')) progress = applyStepEvent(progress, step, 'cr-1');
    progress = applyStepEvent(progress, { ...fixture.createSteps('cr-2', 'done')[5] }, 'cr-1');
    expect(progress.step).toBe('boot');
    expect(progress.done).toBe(false);
    expect(stepStatuses(progress)).toEqual({ prepare: 'done', create: 'done', boot: 'running', link: 'waiting', copy: 'waiting', done: 'waiting' });
  });

  it('is done when the last step arrives, with the new machine', () => {
    let progress = NO_PROGRESS;
    for (const step of fixture.createSteps('cr-1', 'done')) progress = applyStepEvent(progress, step, 'cr-1');
    expect(progress).toMatchObject({ step: 'done', done: true, failed: false, machineId: fixture.linkedMachine.machineId });
    expect(Object.values(stepStatuses(progress)).every((status) => status === 'done')).toBe(true);
  });

  it('marks the step that failed and keeps the problem', () => {
    const problem = { code: 'PROVIDER_NO_CAPACITY' as const, message: 'Modal has no room right now.', at: new Date(NOW).toISOString() };
    let progress = applyStepEvent(NO_PROGRESS, fixture.createSteps('cr-1', 'create')[1], 'cr-1');
    progress = applyStepEvent(progress, { ...fixture.createSteps('cr-1', 'create')[1], id: 'x', problem }, 'cr-1');
    expect(progress.failed).toBe(true);
    expect(progress.problem).toEqual(problem);
    expect(stepStatuses(progress).create).toBe('failed');
  });

  it('takes the server view when it is further along', () => {
    const behind = applyStepEvent(NO_PROGRESS, fixture.createSteps('cr-1', 'prepare')[0], 'cr-1');
    const view = { ...fixture.building, creationId: 'cr-1', state: 'running' as const, step: 'link' as const };
    expect(applyCreationView(behind, view).step).toBe('link');
    expect(applyCreationView(behind, { ...view, step: 'prepare', state: 'failed' }).failed).toBe(true);
    expect(applyCreationView(behind, { ...view, step: 'done', state: 'done', machineId: IDS.modal })).toMatchObject({ done: true, machineId: IDS.modal });
    expect(applyCreationView(behind, undefined)).toBe(behind);
  });

  it('picks the medium size, and compares sizes by value', () => {
    expect(defaultSize(FALLBACK_SIZES)).toEqual(FALLBACK_SIZES[1].size);
    expect(defaultSize([FALLBACK_SIZES[2]])).toEqual(FALLBACK_SIZES[2].size);
    expect(defaultSize([])).toBeNull();
    expect(sameSize({ cpus: 2, memoryGb: 4, diskGb: 20 }, { cpus: 2, memoryGb: 4, diskGb: 20 })).toBe(true);
    expect(sameSize({ cpus: 2, memoryGb: 4, diskGb: 20 }, { cpus: 2, memoryGb: 4, diskGb: 20, gpu: 'L4' })).toBe(false);
  });
});

describe('words on the page', () => {
  const fixture = fleetFixture(NOW);

  it('splits the four words and counts down the invite', () => {
    expect(fingerprintWords(' cedar  lantern quartz-river ')).toEqual(['cedar', 'lantern', 'quartz', 'river']);
    expect(countdownText(14 * 60_000 + 5_000)).toBe('14:05');
    expect(countdownText(999)).toBe('0:01');
    expect(countdownText(-5_000)).toBe('0:00');
  });

  it('says how long ago, sizes, costs and power in plain words', () => {
    expect(relativeTime(undefined, 'en-US', t, NOW)).toBe(t('fleet.time.never'));
    expect(relativeTime(new Date(NOW - 10_000).toISOString(), 'en-US', t, NOW)).toBe(t('fleet.time.justNow'));
    expect(relativeTime(new Date(NOW - 5 * 60_000).toISOString(), 'en-US', t, NOW)).toBe('5 minutes ago');
    expect(relativeTime(new Date(NOW - 3 * 3_600_000).toISOString(), 'en-US', t, NOW)).toBe('3 hours ago');
    expect(formatSize({ cpus: 4, memoryGb: 8, diskGb: 40, gpu: 'L4' }, t)).toContain('L4');
    const money = (value: number) => `$${value.toFixed(2)}`;
    expect(formatCost({ perHourUsd: 0.19, sleepingPerMonthUsd: 0.4, note: 'Storage is billed.' }, t, money)).toEqual([
      t('fleet.cost.perHour', { amount: '$0.19' }), t('fleet.cost.sleepingPerMonth', { amount: '$0.40' }), 'Storage is billed.',
    ]);
    expect(formatCost(undefined, t, money)).toEqual([]);
    const coded = { perHourUsd: 0.4, note: 'Up to $0.4 an hour.', notes: [{ code: 'busy-up-to' as const, usd: 0.4 }, { code: 'asleep-free' as const }] };
    expect(formatCost(coded, t, money)).toEqual([
      t('fleet.cost.perHour', { amount: '$0.40' }), `${t('fleet.cost.note.busyUpTo', { amount: '$0.40' })} ${t('fleet.cost.note.asleepFree')}`,
    ]);
    const de: typeof t = (key, values) => translate('de', key, values);
    expect(formatCost(coded, de, money)[1]).not.toContain('Up to');
    const newer = { note: 'Server words.', notes: [{ code: 'from-a-newer-server' as never }] };
    expect(formatCost(newer, t, money)).toEqual(['Server words.']);
    expect(roleName('builder', de)).toBe(de('ultrateam.role.builder'));
    expect(roleName('operator', de)).toBe('operator');
    expect(controlWhy({ available: false, why: 'English words', reason: 'fixed-disk' }, de)).toBe(de('fleet.control.why.fixedDisk'));
    expect(controlWhy({ available: false, why: 'English words' }, de)).toBe('English words');
    expect(controlWhy({ available: true }, de)).toBeUndefined();
    const modal = fixture.overview.machines.find((machine) => machine.machineId === IDS.modal);
    expect(modal && powerText(modal, t)).toBe(t('fleet.power.sleepsAfter', { minutes: 15 }));
    expect(powerText({ managed: undefined }, t)).toBeNull();
  });

  it('names providers by brand and shows a failed machine by its problem', () => {
    expect(PROVIDER_NAMES).toEqual({ docker: 'Docker', modal: 'Modal', runpod: 'RunPod', fly: 'Fly.io' });
    expect(kindName('runpod', t)).toBe('RunPod');
    expect(kindName('desktop', t)).toBe(t('fleet.kind.desktop'));
    const runpod = fixture.overview.machines.find((machine) => machine.machineId === IDS.runpod);
    expect(runpod && machineSubtitle(runpod, t)).toBe(runpod?.problem?.message);
    expect(machineSubtitle(fixture.overview.thisMachine, t)).toBe(t('fleet.map.thisFlujo'));
  });

  it('says in the list and on the map that a machine answers slowly, but keeps what else is true of it', () => {
    const docker = fixture.overview.machines.find((machine) => machine.machineId === IDS.docker)!;
    const slow = { ...docker, slowDescriptionAt: new Date().toISOString() };
    expect(machineSubtitle({ ...slow, state: 'online' }, t)).toBe('Answers slowly');
    expect(machineSubtitle({ ...slow, state: 'sleeping' }, t)).toBe(t('fleet.state.sleeping'));
  });

  it('says what a team or FACTORY swarm is doing in plain words', () => {
    expect(swarmState('working', t)).toEqual({ label: 'Working', tone: 'success', paused: false, over: false });
    expect(swarmState('paused', t)).toMatchObject({ label: 'Paused', tone: 'warning', paused: true });
    expect(swarmState('finished', t)).toMatchObject({ label: 'Finished', over: true });
    expect(swarmState('retired', t)).toMatchObject({ label: 'Finished', over: true });
    expect(swarmState('failed', t)).toMatchObject({ label: t('fleet.swarm.state.failed'), tone: 'error', over: true });
    expect(swarmState('not-reporting', t)).toMatchObject({ label: 'Not answering', tone: 'warning', over: false });
    expect(swarmState('resting', t)).toMatchObject({ label: 'Resting', over: false });
    expect(swarmState('Mystery', t)).toEqual({ label: 'Mystery', tone: 'default', paused: false, over: false });
  });
});

describe('calling the fleet routes', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  const installFetch = (mock: jest.Mock) => { global.fetch = mock as unknown as typeof fetch; };

  function answer(status: number, body: unknown) {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return jest.fn(async (_url: string, _init?: RequestInit) => new Response(text, { status }));
  }

  it('sends the owner header and JSON on writes only', async () => {
    const fetchMock = answer(201, { code: 'c' });
    installFetch(fetchMock);
    await fleetRequest(FLEET_API.invites, { method: 'POST', body: {} }, t);
    await fleetRequest(FLEET_API.overview, {}, t);
    const [writeUrl, writeInit] = fetchMock.mock.calls[0];
    const [, readInit] = fetchMock.mock.calls[1];
    expect(writeUrl).toBe('/api/fleet/invites');
    expect(writeInit?.headers).toEqual(OWNER_ACTION_HEADERS);
    expect(writeInit?.body).toBe('{}');
    expect(readInit?.headers).toEqual({ Accept: 'application/json' });
    expect(readInit?.body).toBeUndefined();
  });

  it('passes the server problem on unchanged', async () => {
    const fixture = fleetFixture(NOW);
    installFetch(answer(401, { problem: fixture.runpodRefusal }));
    const result = await fleetRequest(FLEET_API.accounts, { method: 'POST', body: {} }, t);
    expect(result).toEqual({ ok: false, status: 401, problem: fixture.runpodRefusal });
  });

  it('keeps every problem code the server sends, also the newer ones', () => {
    for (const code of ['ROUTE_MISMATCH', 'SWARM_NOT_FOUND', 'PROGRAM_MISSING', 'IMAGE_NOT_PUBLISHED', 'ACCOUNT_IN_USE'] as const) {
      expect(problemFromAnswer(409, { error: { code, message: 'words', at: 'x' } }, '', t).code).toBe(code);
    }
    expect(problemFromAnswer(409, { error: { code: 'NOT_A_CODE', message: 'words', at: 'x' } }, '', t).code).toBe('INTERNAL');
    expect(problemFromAnswer(409, { error: { code: 'toString', message: 'words', at: 'x' } }, '', t).code).toBe('INTERNAL');
  });

  it('keeps the server words as detail when it sent no problem', async () => {
    installFetch(answer(500, 'Something broke deep inside'));
    const result = await fleetRequest(FLEET_API.overview, {}, t);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem.message).toBe(t('fleet.problem.http', { status: 500 }));
      expect(result.problem.detail).toBe('Something broke deep inside');
      expect(result.problem.action).toBe(t('fleet.problem.tryAgainAction'));
    }
    expect(problemFromAnswer(404, { error: 'Not found' }, '', t)).toMatchObject({ message: t('fleet.problem.missing'), detail: 'Not found' });
    expect(problemFromAnswer(423, null, '', t).message).toBe(t('fleet.problem.locked'));
  });

  it('turns a dropped connection into a problem instead of throwing', async () => {
    installFetch(jest.fn(async () => { throw new TypeError('fetch failed'); }));
    const result = await fleetRequest(FLEET_API.overview, {}, t);
    expect(result).toMatchObject({ ok: false, status: 0, problem: { message: t('fleet.problem.offline'), detail: 'fetch failed' } });
  });

  it('builds machine paths with safe ids', () => {
    expect(FLEET_API.machineAction('m/1')).toBe('/api/fleet/machines/m%2F1/actions');
    expect(FLEET_API.link('m 2')).toBe('/api/fleet/links/m%202');
  });
});
