import { FACTORY_FLEET_REQUEST_KINDS, type FactoryFleetRequest, type FactoryFleetRequestKind, type FactoryFleetRequestStatus } from '@/shared/types/factoryFleets';
import { checkFleetsUrl, type FactoryFleetsConfig } from './fleetsConfig';
import { fetchFleetJson } from './fleetsSnapshot';

/**
 * Changes to a FACTORY fleet, filed through the fleet view server's control door (FACTORY FLEET_OPERATOR.md, "The control
 * door"): `POST <server>/v1/fleets/<name>/requests` with the control token, then `GET .../requests/<id>` for its progress.
 * The operator takes requests about once a minute. FLUJO checks each request the same way the door does, so a wrong
 * one is refused here with the same codes, and adds `by` (who the feed says made the change) itself.
 */

const FLEET_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const REQUEST_ID = /^[a-z0-9-]{3,64}$/;
const STATUSES: FactoryFleetRequestStatus[] = ['waiting', 'queued', 'running', 'retry', 'done', 'failed', 'refused'];

/** The fields each kind takes (besides kind, by and requestId). */
const FIELDS: Record<FactoryFleetRequestKind, readonly string[]> = {
  pause: ['why'], resume: [], 'pause-intake': [], 'resume-intake': [],
  resize: ['machines'], rollout: ['reasoningEffort', 'endpoints'], clear: ['machine'],
  'set-goal': ['text'], 'set-priority': ['issues'], 'cancel-task': ['taskId'], 'retry-task': ['taskId', 'freshTeam'],
};

export class FleetRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const refuse = (code: string, message: string): never => { throw new FleetRequestError(400, code, message); };
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const line = (value: unknown, field: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) refuse('INVALID_FIELD', `${field}: 1 to ${max} characters.`);
  return (value as string).trim();
};

export interface CheckedFleetRequest { fleet: string; body: Record<string, unknown> }

/** Checks what the browser sent: `{ fleet, kind, requestId?, ...fields }`. Returns the door's body without `by`. */
export function checkFleetRequest(input: unknown): CheckedFleetRequest {
  if (!isObject(input)) return refuse('INVALID_JSON', 'Send one JSON object.');
  const { fleet, kind, requestId, ...fields } = input;
  if (typeof fleet !== 'string' || !FLEET_NAME.test(fleet)) refuse('INVALID_FIELD', 'fleet: the fleet\'s name.');
  if (typeof kind !== 'string' || !(FACTORY_FLEET_REQUEST_KINDS as readonly string[]).includes(kind)) refuse('UNKNOWN_KIND', `kind: one of ${FACTORY_FLEET_REQUEST_KINDS.join(', ')}.`);
  if (requestId !== undefined && (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))) refuse('INVALID_FIELD', 'requestId: 3 to 64 of a-z, 0-9 and -.');
  const allowed = FIELDS[kind as FactoryFleetRequestKind];
  for (const field of Object.keys(fields)) if (!allowed.includes(field)) refuse('UNKNOWN_FIELD', `${kind} does not take ${field.slice(0, 40)}.`);
  const body: Record<string, unknown> = { kind, ...(requestId ? { requestId } : {}) };
  switch (kind as FactoryFleetRequestKind) {
    case 'pause':
      if (fields.why === undefined) refuse('MISSING_FIELD', 'pause needs why: the reason, shown while the fleet is paused.');
      body.why = line(fields.why, 'why', 300);
      break;
    case 'resize':
      if (!Number.isSafeInteger(fields.machines) || (fields.machines as number) < 1 || (fields.machines as number) > 256) refuse('INVALID_FIELD', 'machines: a whole number from 1 to 256.');
      body.machines = fields.machines;
      break;
    case 'rollout':
      if (fields.reasoningEffort === undefined && fields.endpoints === undefined) refuse('MISSING_FIELD', 'rollout needs reasoningEffort or endpoints.');
      if (fields.reasoningEffort !== undefined) body.reasoningEffort = line(fields.reasoningEffort, 'reasoningEffort', 20);
      if (fields.endpoints !== undefined) {
        const endpoints = fields.endpoints;
        if (!Array.isArray(endpoints) || endpoints.length < 1 || endpoints.length > 8
          || endpoints.some((endpoint) => typeof endpoint !== 'string' || !/^https:\/\/[^\s]{1,500}$/.test(endpoint))) refuse('INVALID_FIELD', 'endpoints: 1 to 8 https addresses.');
        body.endpoints = endpoints;
      }
      break;
    case 'clear':
      if (typeof fields.machine !== 'string' || !/^m\d{1,3}$/.test(fields.machine)) refuse('INVALID_FIELD', 'machine: a machine name such as m3.');
      body.machine = fields.machine;
      break;
    case 'set-goal':
      if (fields.text === undefined) refuse('MISSING_FIELD', 'set-goal needs text.');
      body.text = line(fields.text, 'text', 4_000);
      break;
    case 'set-priority': {
      const issues = fields.issues;
      if (!Array.isArray(issues) || issues.length > 500 || issues.some((issue) => !Number.isSafeInteger(issue) || issue < 1)
        || new Set(issues).size !== issues.length) refuse('INVALID_FIELD', 'issues: up to 500 different issue numbers.');
      body.issues = issues;
      break;
    }
    case 'cancel-task':
    case 'retry-task':
      body.taskId = line(fields.taskId, 'taskId', 160);
      if (kind === 'retry-task' && fields.freshTeam !== undefined) {
        if (typeof fields.freshTeam !== 'boolean') refuse('INVALID_FIELD', 'freshTeam: true or false.');
        body.freshTeam = fields.freshTeam;
      }
      break;
    default:
      break;
  }
  return { fleet: fleet as string, body };
}

function requestOf(raw: unknown): FactoryFleetRequest | null {
  if (!isObject(raw) || typeof raw.id !== 'string') return null;
  return {
    id: raw.id.slice(0, 80), kind: typeof raw.kind === 'string' ? raw.kind.slice(0, 40) : '',
    by: typeof raw.by === 'string' ? raw.by.slice(0, 80) : null, requestedAt: typeof raw.requestedAt === 'string' ? raw.requestedAt.slice(0, 40) : null,
    status: STATUSES.includes(raw.status as FactoryFleetRequestStatus) ? raw.status as FactoryFleetRequestStatus : 'waiting',
    text: typeof raw.text === 'string' ? raw.text.slice(0, 600) : '',
  };
}

function doorOf(config: FactoryFleetsConfig | null): { base: string; token: string; by: string } {
  if (!config) throw new FleetRequestError(503, 'FACTORY_NOT_CONFIGURED', 'No fleet is set up.');
  if (!config.controlToken) throw new FleetRequestError(409, 'CONTROL_TOKEN_MISSING', 'This FLUJO has no control token for the fleets, so it can only show them.');
  const url = checkFleetsUrl(config.url.href);
  if (!url) throw new FleetRequestError(503, 'FACTORY_CONFIG_INVALID', 'The fleet address is not valid.');
  return { base: url.href, token: config.controlToken, by: config.by };
}

/** The door's refusal, passed on with its code and plain message. */
function doorError(status: number, body: unknown): FleetRequestError {
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const code = typeof error.code === 'string' ? error.code.slice(0, 60) : 'FACTORY_REFUSED';
  const message = typeof error.message === 'string' ? error.message.slice(0, 400) : `The fleet server answered ${status}.`;
  return new FleetRequestError(status >= 500 ? 502 : status === 401 || status === 403 ? 502 : status, code, message);
}

/** Files a checked request. Returns the request as the door took it (status waiting). */
export async function fileFleetRequest(config: FactoryFleetsConfig | null, request: CheckedFleetRequest, fetcher: typeof fetch = fetch): Promise<FactoryFleetRequest> {
  const door = doorOf(config);
  const { status, body } = await fetchFleetJson(`${door.base}/${encodeURIComponent(request.fleet)}/requests`, door.token, fetcher, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...request.body, by: door.by }),
  }, 64_000).catch(() => { throw new FleetRequestError(502, 'FACTORY_UNAVAILABLE', 'The fleet server does not answer.'); });
  if (status !== 200 && status !== 202) throw doorError(status, body);
  const filed = isObject(body) ? requestOf(body.request) : null;
  if (!filed) throw new FleetRequestError(502, 'FACTORY_SOURCE_INVALID', 'The fleet server gave no request back.');
  return filed;
}

/** Where a filed request stands. */
export async function readFleetRequest(config: FactoryFleetsConfig | null, fleet: string, id: string, fetcher: typeof fetch = fetch): Promise<FactoryFleetRequest> {
  if (!FLEET_NAME.test(fleet) || !/^[A-Za-z0-9_.:-]{1,80}$/.test(id)) throw new FleetRequestError(400, 'INVALID_FIELD', 'fleet and request: the fleet\'s name and the request id.');
  const door = doorOf(config);
  const { status, body } = await fetchFleetJson(`${door.base}/${encodeURIComponent(fleet)}/requests/${encodeURIComponent(id)}`, door.token, fetcher, {}, 64_000)
    .catch(() => { throw new FleetRequestError(502, 'FACTORY_UNAVAILABLE', 'The fleet server does not answer.'); });
  if (status !== 200) throw doorError(status, body);
  const request = isObject(body) ? requestOf(body.request) : null;
  if (!request) throw new FleetRequestError(502, 'FACTORY_SOURCE_INVALID', 'The fleet server gave no request back.');
  return request;
}
