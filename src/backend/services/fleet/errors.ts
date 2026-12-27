import type { FleetErrorCode, FleetProblem } from '@/shared/types/fleet';
import { isProblemCode } from '@/shared/problemCodes';
import { refusalOf } from '@/shared/refusal';
import { isDiskFull } from '@/utils/transientFileRetry';

/** HTTP status each fleet error answers with on FLUJO's own routes. */
const STATUS: Record<FleetErrorCode, number> = {
  PEER_UNREACHABLE: 502,
  PEER_TIMEOUT: 504,
  PEER_REFUSED: 502,
  SIGNATURE_REJECTED: 401,
  NOT_LINKED: 404,
  NOT_USED_HERE: 403,
  LINK_REVOKED: 403,
  SCOPE_DENIED: 403,
  INVITE_INVALID: 400,
  INVITE_EXPIRED: 410,
  INVITE_USED: 409,
  CLOCK_SKEW: 401,
  DISK_FULL: 507,
  LOCKED: 502,
  REPLAYED: 401,
  VERSION_MISMATCH: 409,
  SELF_LINK: 400,
  ACCOUNT_NOT_LINKED: 409,
  PROVIDER_AUTH_REJECTED: 401,
  PROVIDER_PERMISSION: 403,
  PROVIDER_QUOTA: 429,
  PROVIDER_NO_CAPACITY: 503,
  PROVIDER_BALANCE_LOW: 402,
  PROVIDER_UNAVAILABLE: 503,
  PROVIDER_REFUSED: 502,
  DOCKER_NOT_RUNNING: 503,
  MACHINE_NOT_FOUND: 404,
  SWARM_NOT_FOUND: 404,
  MACHINE_BOOT_FAILED: 502,
  MACHINE_BUSY: 409,
  COPY_PARTIAL: 207,
  LOGIN_NOT_COPYABLE: 409,
  INVALID_REQUEST: 400,
  INTERNAL: 500,
  ROUTE_MISMATCH: 502,
  PROGRAM_MISSING: 424,
  APP_PROGRAM_MISSING: 424,
  APP_OFF_THERE: 404,
  KEY_STAYS: 409,
  IMAGE_NOT_PUBLISHED: 424,
  KEY_STORE_LOCKED: 503,
  KEY_SECRET_MISSING: 503,
};

/** Problems that end by themselves: the machine is off, busy, waking or lost contact for a moment. */
export const PASSING_PROBLEMS: ReadonlySet<string> = new Set<FleetErrorCode>([
  'PEER_UNREACHABLE', 'PEER_TIMEOUT', 'MACHINE_BUSY', 'MACHINE_BOOT_FAILED', 'PROVIDER_NO_CAPACITY', 'PROVIDER_UNAVAILABLE',
  'DOCKER_NOT_RUNNING', 'CLOCK_SKEW', 'DISK_FULL', 'REPLAYED', 'ROUTE_MISMATCH',
]);

/** Undefined when nobody can tell from the code. */
export function endsByItself(code: string): boolean | undefined {
  return code in STATUS && code !== 'INTERNAL' ? PASSING_PROBLEMS.has(code) : undefined;
}

export function fleetProblem(
  code: FleetErrorCode,
  message: string,
  extra: Partial<Omit<FleetProblem, 'code' | 'message' | 'at'>> = {},
): FleetProblem {
  return { code, message, ...extra, at: new Date().toISOString() };
}

/** Every fleet failure is thrown as this, so routes and the UI keep the code, the plain message and the provider's words. */
export class FleetError extends Error {
  readonly problem: FleetProblem;

  constructor(problem: FleetProblem) {
    super(problem.message);
    this.name = 'FleetError';
    this.problem = problem;
  }

  get status(): number {
    return STATUS[this.problem.code];
  }

  static of(code: FleetErrorCode, message: string, extra?: Partial<Omit<FleetProblem, 'code' | 'message' | 'at'>>): FleetError {
    return new FleetError(fleetProblem(code, message, extra));
  }
}

/** The exact reason in a failure, when the pages have a sentence for it. */
export function sentenceOf(failure: unknown): Pick<FleetProblem, 'refusal'> {
  const { code, values } = refusalOf(failure);
  return isProblemCode(code) ? { refusal: { code, ...(values && { values }) } } : {};
}

/** A machine whose FLUJO waits for its password refuses everything until then. */
export const lockedThere = (): FleetError =>
  FleetError.of('LOCKED', 'FLUJO is locked on that machine.', { action: 'Unlock FLUJO on that machine.' });

export function isFleetError(value: unknown): value is FleetError {
  return value instanceof FleetError;
}

export const noRoom = (detail?: string): FleetProblem =>
  fleetProblem('DISK_FULL', 'The disk is full.', { action: 'Make some room; FLUJO goes on by itself.', ...(detail ? { detail } : {}) });

/** Turns any thrown value into a problem without losing its words. */
export function problemFrom(error: unknown, fallback: FleetErrorCode = 'INTERNAL'): FleetProblem {
  if (isFleetError(error)) return error.problem;
  const detail = error instanceof Error ? error.message : String(error);
  if (isDiskFull(error)) return noRoom(detail);
  return fleetProblem(fallback, 'Something went wrong.', { detail });
}

export function fleetStatus(error: unknown): number {
  return isFleetError(error) ? error.status : 500;
}
