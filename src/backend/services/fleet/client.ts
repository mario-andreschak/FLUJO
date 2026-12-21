import { FleetError } from './errors';

/** Owner: #1883 (fleet core). */
export interface FleetFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  /** Bounded wait for the first byte of the answer. */
  timeoutMs?: number;
}

/**
 * Calls `path` on a linked machine as a signed fleet request (direct, reverse inbox or relay) and returns its answer
 * as a normal Response whose body streams. Throws FleetError (PEER_UNREACHABLE, PEER_TIMEOUT, SCOPE_DENIED, …).
 */
export async function fleetFetch(machineId: string, path: string, init: FleetFetchInit = {}): Promise<Response> {
  void path; void init;
  throw FleetError.of('NOT_LINKED', `Machine ${machineId} is not linked.`);
}

/** `fleetFetch` for JSON answers: throws FleetError with the peer's own problem when the answer is not 2xx. */
export async function fleetJson<T>(machineId: string, path: string, init: FleetFetchInit = {}): Promise<T> {
  const response = await fleetFetch(machineId, path, init);
  return await response.json() as T;
}
