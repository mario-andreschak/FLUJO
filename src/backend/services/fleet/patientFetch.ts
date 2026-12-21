import { Agent, fetch as undiciFetch } from 'undici';

/**
 * The fetch every fleet call goes through. Node's own fetch gives up when an answer's headers, or its next piece,
 * take five minutes; a question to another machine may think for an hour before its answer starts. These
 * connections never give up on their own: each caller ends its call with its own bounded wait or signal.
 */

/** The longest a fleet call may wait for its answer to start: an ask allows an hour, plus a minute to get there. */
export const LONGEST_CALL_MS = 61 * 60_000;

export const PATIENT_TIMEOUTS = { headersTimeout: 0, bodyTimeout: 0 } as const;

type UndiciInput = Parameters<typeof undiciFetch>[0];
type UndiciInit = NonNullable<Parameters<typeof undiciFetch>[1]>;

interface PatientGlobals { __flujoFleetPatientAgent?: Agent }
const root = globalThis as typeof globalThis & PatientGlobals;
const agent = (): Agent => (root.__flujoFleetPatientAgent ??= new Agent(PATIENT_TIMEOUTS));

/** undici's own Response class: the same fetch Response, typed by undici's copy of the web types. */
function isResponse(value: unknown): value is Response {
  return typeof value === 'object' && value !== null && 'status' in value && 'headers' in value && 'body' in value;
}

export const patientFetch: typeof fetch = async (input, init) => {
  const answer: unknown = await undiciFetch(input as UndiciInput, { ...(init as UndiciInit), dispatcher: agent() });
  if (!isResponse(answer)) throw new TypeError('The fleet transport answered without a response.');
  return answer;
};
