import type {
  FactoryFleet, FactoryFleetColumn, FactoryFleetMember, FactoryFleets, FactoryFleetState, FactoryFleetTask,
} from '@/shared/types/factoryFleets';

/**
 * FACTORY cloud-lite fleets for the Waves "FACTORY" view: read on the server from FACTORY's fleet view server
 * (`factory operator present`, 127.0.0.1 only, bearer token) and passed on as a bounded, checked copy. The token
 * stays on the server; the browser only ever gets the fleets.
 *
 *   FACTORY_FLEETS_URL=http://127.0.0.1:4344/v1/fleets
 *   FACTORY_FLEETS_TOKEN=<the viewer token>
 */

type Env = Readonly<Record<string, string | undefined>>;
const COLUMNS: FactoryFleetColumn[] = ['todo', 'doing', 'review', 'done'];
const STATES: FactoryFleetState[] = ['working', 'starting', 'resting', 'retired', 'not-reporting', 'unavailable'];
const MEMBER_STATES: FactoryFleetMember['state'][] = ['working', 'waiting', 'starting', 'broken', 'asleep'];
const ROLES: FactoryFleetMember['role'][] = ['lead', 'builder', 'reviewer'];
const MAX_BYTES = 8_000_000;

export function factoryFleetsConfigured(env: Env = process.env): boolean {
  return Boolean(env.FACTORY_FLEETS_URL && env.FACTORY_FLEETS_TOKEN);
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): string | null => typeof value === 'string' ? value.slice(0, max) : null;
const count = (value: unknown): number => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
const list = (value: unknown, max: number): unknown[] => Array.isArray(value) ? value.slice(0, max) : [];
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(value as T) ? value as T : fallback;
function invalid(): never { throw new Error('FACTORY_SOURCE_INVALID'); }

function fleetOf(raw: unknown): FactoryFleet {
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
  })).filter((task) => task.taskId);
  const members: FactoryFleetMember[] = list(raw.members, 2_000).filter(isObject).map((member) => ({
    name: text(member.name, 128) ?? '', machine: text(member.machine, 32) ?? '', role: oneOf(member.role, ROLES, 'builder'),
    state: oneOf(member.state, MEMBER_STATES, 'waiting'), task: text(member.task, 160), note: text(member.note, 400),
    ...(typeof member.problem === 'string' ? { problem: member.problem.slice(0, 200) } : {}),
  })).filter((member) => member.name);
  return {
    fleetId: raw.fleetId, observedAt: text(raw.observedAt, 40) ?? '', state: oneOf(raw.state, STATES, 'unavailable'),
    fleet: { app: text(fleet.app, 80), machines: count(fleet.machines), agentsPerMachine: Number.isSafeInteger(fleet.agentsPerMachine) ? fleet.agentsPerMachine as number : null,
      model: text(fleet.model, 120), reasoningEffort: text(fleet.reasoningEffort, 20), goal: text(fleet.goal, 400) },
    operator: { reporting: operator.reporting === true, lastRoundAt: text(operator.lastRoundAt, 40), problems: list(operator.problems, 10).map((problem) => text(problem, 300) ?? '').filter(Boolean) },
    intake: intake ? { queue: Number.isSafeInteger(intake.queue) ? intake.queue as number : null, active: count(intake.active),
      byStatus: Object.fromEntries(Object.entries(isObject(intake.byStatus) ? intake.byStatus : {}).slice(0, 20).map(([key, value]) => [key.slice(0, 40), count(value)])) } : null,
    boardSeenAt: text(raw.boardSeenAt, 40),
    machines: list(raw.machines, 256).filter(isObject).map((machine) => ({ name: text(machine.name, 32) ?? '', state: text(machine.state, 32) ?? 'unknown',
      ...(machine.failing ? { failing: true } : {}), ...(machine.parked ? { parked: true } : {}) })),
    members, working: members.filter((member) => member.state === 'working').length,
    board: { counts: Object.fromEntries(COLUMNS.map((column) => [column, count(counts[column])])) as Record<FactoryFleetColumn, number>, total: count(board.total), tasks },
    messages: list(raw.messages, 200).filter(isObject).map((message) => ({ messageId: text(message.messageId, 160) ?? '', from: text(message.from, 128) ?? '',
      to: text(message.to, 128) ?? '', text: text(message.text, 2_000) ?? '', at: text(message.at, 40) })).filter((message) => message.from && message.text),
    feed: list(raw.feed, 50).filter(isObject).map((line) => ({ at: text(line.at, 40) ?? '', text: text(line.text, 400) ?? '' })).filter((line) => line.text),
  };
}

export async function readFactoryFleets(env: Env = process.env, fetcher: typeof fetch = fetch): Promise<FactoryFleets> {
  const { FACTORY_FLEETS_URL: rawUrl, FACTORY_FLEETS_TOKEN: token } = env;
  if (!rawUrl || !token) throw new Error('FACTORY_NOT_CONFIGURED');
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error('FACTORY_CONFIG_INVALID');
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error('FACTORY_CONFIG_INVALID'); }
  // The fleet view server listens on this machine only; anything else would send the token elsewhere.
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password
    || url.search || url.hash || url.pathname !== '/v1/fleets') throw new Error('FACTORY_CONFIG_INVALID');
  const response = await fetcher(url.href, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('FACTORY_SOURCE_UNAVAILABLE');
  if (!response.body) throw new Error('FACTORY_SOURCE_INVALID');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw new Error('FACTORY_SOURCE_INVALID');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  let source: unknown;
  try { source = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { invalid(); }
  if (!isObject(source) || source.schemaVersion !== 1 || source.scope !== 'cloud-lite-fleets' || !isObject(source.capabilities)
    || source.capabilities.commands !== false || !Array.isArray(source.fleets)) invalid();
  return { observedAt: text(source.observedAt, 40) ?? new Date().toISOString(), fleets: source.fleets.slice(0, 64).map(fleetOf) };
}
