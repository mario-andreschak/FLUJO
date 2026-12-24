import {
  FACTORY_FLEET_REQUEST_KINDS,
  type FactoryFleet, type FactoryFleetColumn, type FactoryFleetControl, type FactoryFleetMember, type FactoryFleets,
  type FactoryFleetState, type FactoryFleetTask,
} from '@/shared/types/factoryFleets';
import { checkFleetsUrl, type FactoryFleetsConfig } from './fleetsConfig';

/**
 * FACTORY cloud-lite fleets for the Waves "FACTORY" view: read on the server from FACTORY's fleet view server
 * (`factory operator present`, bearer token) and passed on whole, as a checked copy. The tokens stay on the server;
 * the browser only ever gets the fleets. Where the server is and its tokens: fleetsConfig.ts.
 */

const COLUMNS: FactoryFleetColumn[] = ['todo', 'doing', 'review', 'done'];
const STATES: FactoryFleetState[] = ['working', 'starting', 'resting', 'paused', 'retired', 'not-reporting', 'unavailable'];
const MEMBER_STATES: FactoryFleetMember['state'][] = ['working', 'waiting', 'starting', 'broken', 'asleep'];
const ROLES: FactoryFleetMember['role'][] = ['lead', 'builder', 'reviewer'];
const SILENT_MS = 8_000;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === 'string' ? value : null;
const count = (value: unknown): number => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(value as T) ? value as T : fallback;
function invalid(): never { throw new Error('FACTORY_SOURCE_INVALID'); }
const issueNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const strings = (value: unknown): string[] => list(value).filter((item): item is string => typeof item === 'string' && item !== '');

/** One control of the door: whether it can be used now, why not, and what its button needs. */
function controlOf(raw: unknown): FactoryFleetControl | null {
  if (!isObject(raw) || typeof raw.available !== 'boolean') return null;
  return {
    available: raw.available,
    ...(typeof raw.why === 'string' ? { why: raw.why } : {}),
    ...(Array.isArray(raw.efforts) ? { efforts: strings(raw.efforts) } : {}),
    ...(typeof raw.reasoningEffort === 'string' ? { reasoningEffort: raw.reasoningEffort } : {}),
    ...(Number.isSafeInteger(raw.machines) ? { machines: raw.machines as number } : {}),
    // FACTORY names the failing machines `machines` on `clear`; kept apart from resize's number.
    ...(Array.isArray(raw.machines) ? { failing: strings(raw.machines) } : {}),
    ...(Array.isArray(raw.taskIds) ? { taskIds: strings(raw.taskIds) } : {}),
    ...(Array.isArray(raw.issues) ? { issues: list(raw.issues).filter(issueNumber) as number[] } : {}),
  };
}

function controlsOf(raw: unknown): FactoryFleet['controls'] {
  if (!isObject(raw)) return undefined;
  const controls: NonNullable<FactoryFleet['controls']> = {};
  for (const kind of FACTORY_FLEET_REQUEST_KINDS) {
    const control = controlOf(raw[kind]);
    if (control) controls[kind] = control;
  }
  if (isObject(raw.addWork) && typeof raw.addWork.label === 'string') {
    controls.addWork = { label: raw.addWork.label, how: text(raw.addWork.how) ?? '' };
  }
  return controls;
}

function fleetOf(raw: unknown, control: boolean): FactoryFleet {
  if (!isObject(raw) || typeof raw.fleetId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(raw.fleetId)) invalid();
  const fleet = isObject(raw.fleet) ? raw.fleet : {};
  const operator = isObject(raw.operator) ? raw.operator : {};
  const intake = isObject(raw.intake) ? raw.intake : null;
  const board = isObject(raw.board) ? raw.board : {};
  const counts = isObject(board.counts) ? board.counts : {};
  const tasks: FactoryFleetTask[] = list(board.tasks).filter(isObject).map((task) => ({
    taskId: text(task.taskId) ?? '', title: text(task.title) ?? '', assignee: text(task.assignee), reviewer: text(task.reviewer),
    status: text(task.status) ?? '', column: oneOf(task.column, COLUMNS, 'todo'),
    ...(typeof task.checklist === 'string' ? { checklist: task.checklist } : {}),
    ...(Number.isSafeInteger(task.round) ? { round: task.round as number } : {}),
    ...(issueNumber(task.issue) ? { issue: task.issue } : {}),
    ...(typeof task.piece === 'string' ? { piece: task.piece } : {}),
  })).filter((task) => task.taskId);
  const paused = isObject(raw.paused) ? raw.paused : null;
  const intakePaused = intake && typeof intake.paused === 'string' ? intake.paused : false;
  const members: FactoryFleetMember[] = list(raw.members).filter(isObject).map((member) => ({
    name: text(member.name) ?? '', machine: text(member.machine) ?? '', role: oneOf(member.role, ROLES, 'builder'),
    state: oneOf(member.state, MEMBER_STATES, 'waiting'), task: text(member.task), note: text(member.note),
    ...(typeof member.problem === 'string' ? { problem: member.problem } : {}),
  })).filter((member) => member.name);
  const controls = control ? controlsOf(raw.controls) : undefined;
  return {
    fleetId: raw.fleetId, observedAt: text(raw.observedAt) ?? '', state: oneOf(raw.state, STATES, 'unavailable'),
    paused: paused ? { since: text(paused.since), why: text(paused.why), by: text(paused.by), stopped: paused.stopped === true, resuming: paused.resuming === true } : null,
    fleet: { app: text(fleet.app), machines: count(fleet.machines), agentsPerMachine: Number.isSafeInteger(fleet.agentsPerMachine) ? fleet.agentsPerMachine as number : null,
      model: text(fleet.model), reasoningEffort: text(fleet.reasoningEffort), goal: text(fleet.goal),
      ...(typeof fleet.goalSetAt === 'string' ? { goalSetAt: fleet.goalSetAt } : {}), ...(typeof fleet.goalBy === 'string' ? { goalBy: fleet.goalBy } : {}) },
    operator: { reporting: operator.reporting === true, lastRoundAt: text(operator.lastRoundAt), problems: list(operator.problems).map((problem) => text(problem) ?? '').filter(Boolean),
      ...(typeof operator.job === 'string' ? { job: operator.job } : {}) },
    intake: intake ? { queue: Number.isSafeInteger(intake.queue) ? intake.queue as number : null, active: count(intake.active),
      byStatus: Object.fromEntries(Object.entries(isObject(intake.byStatus) ? intake.byStatus : {}).map(([key, value]) => [key, count(value)])),
      paused: intakePaused, ...(typeof intake.label === 'string' ? { label: intake.label } : {}),
      ...(Array.isArray(intake.priority) ? { priority: list(intake.priority).filter(issueNumber) as number[] } : {}) } : null,
    boardSeenAt: text(raw.boardSeenAt),
    machines: list(raw.machines).filter(isObject).map((machine) => ({ name: text(machine.name) ?? '', state: text(machine.state) ?? 'unknown',
      ...(machine.failing ? { failing: true } : {}), ...(machine.parked ? { parked: true } : {}) })),
    members, working: members.filter((member) => member.state === 'working').length,
    board: { counts: Object.fromEntries(COLUMNS.map((column) => [column, count(counts[column])])) as Record<FactoryFleetColumn, number>, total: count(board.total), tasks },
    messages: list(raw.messages).filter(isObject).map((message) => ({ messageId: text(message.messageId) ?? '', from: text(message.from) ?? '',
      to: text(message.to) ?? '', text: text(message.text) ?? '', at: text(message.at) })).filter((message) => message.from && message.text),
    feed: list(raw.feed).filter(isObject).map((line) => ({ at: text(line.at) ?? '', text: text(line.text) ?? '',
      ...(typeof line.by === 'string' ? { by: line.by } : {}) })).filter((line) => line.text),
    ...(controls ? { controls } : {}),
  };
}

/** GET with a bearer, waiting as long as something arrives. Errors: FACTORY_SOURCE_UNAVAILABLE. A body that is no JSON is null. */
export async function fetchFleetJson(url: string, token: string, fetcher: typeof fetch, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
  const stop = new AbortController();
  const silence = setTimeout(() => stop.abort(), SILENT_MS);
  let status: number;
  const chunks: Uint8Array[] = [];
  try {
    const response = await fetcher(url, {
      ...init, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(init.headers as Record<string, string> | undefined) },
      redirect: 'error', cache: 'no-store', signal: stop.signal,
    });
    status = response.status;
    for await (const chunk of response.body ?? []) {
      silence.refresh();
      chunks.push(chunk);
    }
  } catch { throw new Error('FACTORY_SOURCE_UNAVAILABLE'); } finally { clearTimeout(silence); }
  try { return { status, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; } catch { return { status, body: null }; }
}

export async function readFactoryFleets(config: FactoryFleetsConfig | null, fetcher: typeof fetch = fetch): Promise<FactoryFleets> {
  if (!config) throw new Error('FACTORY_NOT_CONFIGURED');
  // checkFleetsUrl again: the address decides where the token goes.
  const url = checkFleetsUrl(config.url.href);
  if (!url) throw new Error('FACTORY_CONFIG_INVALID');
  const { status, body: source } = await fetchFleetJson(url.href, config.viewerToken, fetcher);
  if (status < 200 || status >= 300) throw new Error('FACTORY_SOURCE_UNAVAILABLE');
  if (!isObject(source) || source.schemaVersion !== 1 || source.scope !== 'cloud-lite-fleets' || !isObject(source.capabilities)
    || typeof source.capabilities.commands !== 'boolean' || !Array.isArray(source.fleets)) invalid();
  // The server offers the control door only when started with a control token; this FLUJO needs it as well.
  const control = source.capabilities.commands === true && Boolean(config.controlToken);
  return {
    observedAt: text(source.observedAt) ?? new Date().toISOString(),
    fleets: source.fleets.map((fleet) => fleetOf(fleet, control)),
    control, by: control ? config.by : null,
  };
}
