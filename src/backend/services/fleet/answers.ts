import { NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { FleetError, fleetStatus, isFleetError, problemFrom } from './errors';

const log = createLogger('backend/services/fleet/answers');

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export function fleetAnswer(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * The answer for a failed fleet route: `{ error, problem }`, so callers that only read `error` still get the plain
 * message and the Fleet page gets the code, the other side's own words and what to do.
 */
export function fleetFailure(error: unknown, what: string): NextResponse {
  if (!isFleetError(error)) log.error(`${what} failed`, error);
  const problem = problemFrom(error);
  return NextResponse.json({ error: problem.message, problem }, { status: fleetStatus(error), headers: NO_STORE });
}

/** Runs a fleet route: unlock gate first, then the handler; every failure answers with its problem. */
export async function fleetRoute(what: string, handler: () => Promise<Response>): Promise<Response> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return await handler();
  } catch (error) {
    return fleetFailure(error, what);
  }
}

/** Like `fleetRoute`, but failures answer in OpenAI's error shape, for the model relay that OpenAI clients call. */
export async function fleetOpenAiRoute(what: string, handler: () => Promise<Response>): Promise<Response> {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  try {
    return await handler();
  } catch (error) {
    if (!isFleetError(error)) log.error(`${what} failed`, error);
    const problem = problemFrom(error);
    const message = [problem.message, problem.detail, problem.action].filter(Boolean).join(' ');
    return NextResponse.json({ error: { message, type: 'fleet_error', code: problem.code, param: null } },
      { status: fleetStatus(error), headers: NO_STORE });
  }
}

/** A JSON object body, or a FleetError that says what the route expects. */
export async function readFleetBody(request: Request, expected: string): Promise<Record<string, unknown>> {
  const body = await readJsonBody(request);
  const value: unknown = body.ok ? body.value : undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw FleetError.of('INVALID_REQUEST', `Send JSON with ${expected}.`);
  }
  return value as Record<string, unknown>;
}

/** Machine ids are `m_` + 26 base32 characters (docs/features/fleet.md, "Machine identity"). */
export const MACHINE_ID = /^m_[A-Za-z0-9]{26}$/;

export function checkMachineId(machineId: string | undefined): string {
  if (!machineId || !MACHINE_ID.test(machineId)) {
    throw FleetError.of('INVALID_REQUEST', 'That is not a machine id.', { action: 'Use the id the Fleet page shows for the machine.' });
  }
  return machineId;
}
