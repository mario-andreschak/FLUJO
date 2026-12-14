import {
  FACTORY_FLEET_REQUEST_KINDS,
  type FactoryFleet, type FactoryFleetColumn, type FactoryFleetControl, type FactoryFleetMember, type FactoryFleets,
  type FactoryFleetState, type FactoryFleetTask,
} from '@/shared/types/factoryFleets';
import { checkFleetsUrl, type FactoryFleetsConfig } from './fleetsConfig';

/**
 * FACTORY cloud-lite fleets for the Waves "FACTORY" view: read on the server from FACTORY's fleet view server
 * (`factory operator present`, bearer token) and passed on as a bounded, checked copy. The tokens stay on the server;
 * the browser only ever gets the fleets. Where the server is and its tokens: fleetsConfig.ts.
 */

const COLUMNS: FactoryFleetColumn[] = ['todo', 'doing', 'review', 'done'];
const STATES: FactoryFleetState[] = ['working', 'starting', 'resting', 'paused', 'retired', 'not-reporting', 'unavailable'];
const MEMBER_STATES: FactoryFleetMember['state'][] = ['working', 'waiting', 'starting', 'broken', 'asleep'];
const ROLES: FactoryFleetMember['role'][] = ['lead', 'builder', 'reviewer'];
const MAX_BYTES = 8_000_000;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): string | null => typeof value === 'string' ? value.slice(0, max) : null;
const count = (value: unknown): number => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
const list = (value: unknown, max: number): unknown[] => Array.isArray(value) ? value.slice(0, max) : [];
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(value as T) ? value as T : fallback;
function invalid(): never { throw new Error('FACTORY_SOURCE_INVALID'); }
const issueNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const strings = (value: unknown, max: number, length: number): string[] => list(value, max).map((item) => text(item, length)).filter((item): item is string => Boolean(item));

/** One control of the door: whether it can be used now, why not, and what its button needs. */
function controlOf(raw: unknown): FactoryFleetControl | null {
  if (!isObject(raw) || typeof raw.available !== 'boolean') return null;
  return {
    available: raw.available,
    ...(typeof raw.why === 'string' ? { why: raw.why.slice(0, 300) } : {}),
    ...(Array.isArray(raw.efforts) ? { efforts: strings(raw.efforts, 12, 20) } : {}),
    ...(typeof raw.reasoningEffort === 'string' ? { reasoningEffort: raw.reasoningEffort.slice(0, 20) } : {}),
    ...(Number.isSafeInteger(raw.machines) ? { machines: raw.machines as number } : {}),
    // FACTORY names the failing machines `machines` on `clear`; kept apart from resize's number.
    ...(Array.isArray(raw.machines) ? { failing: strings(raw.machines, 256, 32) } : {}),
    ...(Array.isArray(raw.taskIds) ? { taskIds: strings(raw.taskIds, 500, 160) } : {}),
    ...(Array.isArray(raw.issues) ? { issues: list(raw.issues, 500).filter(issueNumber) as number[] } : {}),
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
    controls.addWork = { label: raw.addWork.label.slice(0, 80), how: text(raw.addWork.how, 300) ?? '' };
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
  const tasks: FactoryFleetTask[] = list(board.tasks, 2_000).filter(isObject).map((task) => ({
    taskId: text(task.taskId, 160) ?? '', title: text(task.title, 300) ?? '', assignee: text(task.assignee, 128), reviewer: text(task.reviewer, 128),
    status: text(task.status, 40) ?? '', column: oneOf(task.column, COLUMNS, 'todo'),
    ...(typeof task.checklist === 'string' ? { checklist: task.checklist.slice(0, 80) } : {}),
    ...(Number.isSafeInteger(task.round) ? { round: task.round as number } : {}),
    ...(issueNumber(task.issue) ? { issue: task.issue } : {}),
    ...(typeof task.piece === 'string' ? { piece: task.piece.slice(0, 40) } : {}),
  })).filter((task) => task.taskId);
  const paused = isObject(raw.paused) ? raw.paused : null;
  const intakePaused = intake && typeof intake.paused === 'string' ? intake.paused.slice(0, 80) : false;
  const members: FactoryFleetMember[] = list(raw.members, 2_000).filter(isObject).map((member) => ({
    name: text(member.name, 128) ?? '', machine: text(member.machine, 32) ?? '', role: oneOf(member.role, ROLES, 'builder'),
    state: oneOf(member.state, MEMBER_STATES, 'waiting'), task: text(member.task, 160), note: text(member.note, 400),
    ...(typeof member.problem === 'string' ? { problem: member.problem.slice(0, 200) } : {}),
  })).filter((member) => member.name);
  const controls = control ? controlsOf(raw.controls) : undefined;
  return {
    fleetId: raw.fleetId, observedAt: text(raw.observedAt, 40) ?? '', state: oneOf(raw.state, STATES, 'unavailable'),
    paused: paused ? { since: text(paused.since, 40), why: text(paused.why, 300), by: text(paused.by, 80), stopped: paused.stopped === true, resuming: paused.resuming === true } : null,
    fleet: { app: text(fleet.app, 80), machines: count(fleet.machines), agentsPerMachine: Number.isSafeInteger(fleet.agentsPerMachine) ? fleet.agentsPerMachine as number : null,
      model: text(fleet.model, 120), reasoningEffort: text(fleet.reasoningEffort, 20), goal: text(fleet.goal, 4_000),
      ...(typeof fleet.goalSetAt === 'string' ? { goalSetAt: fleet.goalSetAt.slice(0, 40) } : {}), ...(typeof fleet.goalBy === 'string' ? { goalBy: fleet.goalBy.slice(0, 80) } : {}) },
    operator: { reporting: operator.reporting === true, lastRoundAt: text(operator.lastRoundAt, 40), problems: list(operator.problems, 10).map((problem) => text(problem, 300) ?? '').filter(Boolean),
      ...(typeof operator.job === 'string' ? { job: operator.job.slice(0, 40) } : {}) },
    intake: intake ? { queue: Number.isSafeInteger(intake.queue) ? intake.queue as number : null, active: count(intake.active),
      byStatus: Object.fromEntries(Object.entries(isObject(intake.byStatus) ? intake.byStatus : {}).slice(0, 20).map(([key, value]) => [key.slice(0, 40), count(value)])),
      paused: intakePaused, ...(typeof intake.label === 'string' ? { label: intake.label.slice(0, 80) } : {}),
      ...(Array.isArray(intake.priority) ? { priority: list(intake.priority, 500).filter(issueNumber) as number[] } : {}) } : null,
    boardSeenAt: text(raw.boardSeenAt, 40),
    machines: list(raw.machines, 256).filter(isObject).map((machine) => ({ name: text(machine.name, 32) ?? '', state: text(machine.state, 32) ?? 'unknown',
      ...(machine.failing ? { failing: true } : {}), ...(machine.parked ? { parked: true } : {}) })),
    members, working: members.filter((member) => member.state === 'working').length,
    board: { counts: Object.fromEntries(COLUMNS.map((column) => [column, count(counts[column])])) as Record<FactoryFleetColumn, number>, total: count(board.total), tasks },
    messages: list(raw.messages, 200).filter(isObject).map((message) => ({ messageId: text(message.messageId, 160) ?? '', from: text(message.from, 128) ?? '',
      to: text(message.to, 128) ?? '', text: text(message.text, 2_000) ?? '', at: text(message.at, 40) })).filter((message) => message.from && message.text),
    feed: list(raw.feed, 50).filter(isObject).map((line) => ({ at: text(line.at, 40) ?? '', text: text(line.text, 400) ?? '',
      ...(typeof line.by === 'string' ? { by: line.by.slice(0, 80) } : {}) })).filter((line) => line.text),
    ...(controls ? { controls } : {}),
  };
}

/** GET with a bearer, read at most `maxBytes` of JSON. Errors: FACTORY_SOURCE_UNAVAILABLE / FACTORY_SOURCE_INVALID. */
export async function fetchFleetJson(url: string, token: string, fetcher: typeof fetch, init: RequestInit = {}, maxBytes = MAX_BYTES): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await fetcher(url, {
      ...init, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(init.headers as Record<string, string> | undefined) },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
  } catch { throw new Error('FACTORY_SOURCE_UNAVAILABLE'); }
  if (!response.body) return { status: response.status, body: null };
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('FACTORY_SOURCE_INVALID');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try { return { status: response.status, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; } catch { return { status: response.status, body: null }; }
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
    observedAt: text(source.observedAt, 40) ?? new Date().toISOString(),
    fleets: source.fleets.slice(0, 64).map((fleet) => fleetOf(fleet, control)),
    control, by: control ? config.by : null,
  };
}
