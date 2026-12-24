import { Agent, fetch as undiciFetch } from 'undici';

const A2A_TRANSPORT_TIMEOUTS = { headersTimeout: 0, bodyTimeout: 0 } as const;
type UndiciInput = Parameters<typeof undiciFetch>[0];
type UndiciInit = NonNullable<Parameters<typeof undiciFetch>[1]>;

interface A2ATransportGlobals { __flujoA2APatientAgent?: Agent }
const root = globalThis as typeof globalThis & A2ATransportGlobals;
const agent = (): Agent => (root.__flujoA2APatientAgent ??= new Agent(A2A_TRANSPORT_TIMEOUTS));

function isResponse(value: unknown): value is Response {
  return typeof value === 'object' && value !== null && 'status' in value && 'headers' in value && 'body' in value;
}

/** A2A turns use their caller's bounded AbortSignal, not Undici's five-minute inactivity defaults. */
export const patientA2AFetch: typeof fetch = async (input, init) => {
  const response: unknown = await undiciFetch(
    input as UndiciInput,
    { ...(init as UndiciInit), dispatcher: agent() },
  );
  if (!isResponse(response)) throw new TypeError('The A2A transport answered without a response.');
  return response;
};
