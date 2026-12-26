import net from 'node:net';
import tls from 'node:tls';
import { Agent, buildConnector, errors, fetch as undiciFetch } from 'undici';
import { machineIssuer } from './machineCertificate';

/**
 * The fetch every fleet call goes through. Node's own fetch gives up when an answer's headers, or its next piece,
 * take five minutes; a question to another machine may think for an hour before its answer starts. These
 * connections never give up on their own: each caller ends its call with its own bounded wait or signal.
 */

/**
 * As long as a timer can run, 24 days: a call without a time limit of its own waits this long for its answer to
 * start. The other machine says every 15 seconds that it is still at work, so a dead one is noticed long before.
 */
export const LONGEST_CALL_MS = 2_147_000_000;

/** An older FLUJO says nothing until its answer is ready; it never took longer than this. */
export const FIRST_SIGN_MS = 61 * 60_000;

/** A machine that is there takes a connection at once, however busy its FLUJO is: the computer answers, not FLUJO. */
export const CONNECT_MS = 4_000;

export const PATIENT_TIMEOUTS = { headersTimeout: 0, bodyTimeout: 0 } as const;

type UndiciInput = Parameters<typeof undiciFetch>[0];
type UndiciInit = NonNullable<Parameters<typeof undiciFetch>[1]>;

export interface FleetRequestInit extends RequestInit {
  /**
   * The public key of the machine this call is for, when it is called encrypted on the home network: nothing is sent
   * unless whoever answers there proves it holds that key.
   */
  peerKey?: string;
}

export type FleetFetch = (input: string | URL | Request, init?: FleetRequestInit) => Promise<Response>;

interface PatientGlobals { __flujoFleetPatientAgent?: Agent; __flujoFleetPeerAgents?: Map<string, Agent> }
const root = globalThis as typeof globalThis & PatientGlobals;

/** Connects within `CONNECT_MS`. What comes after that, such as agreeing on the encryption, has the time it needs. */
function soonConnected(security: buildConnector.BuildOptions = {}): buildConnector.connector {
  const encrypt = buildConnector(security);
  return (options, callback) => {
    const encrypted = options.protocol === 'https:';
    const socket = net.connect({ host: options.hostname, port: Number(options.port) || (encrypted ? 443 : 80), noDelay: true, keepAlive: true, keepAliveInitialDelay: 60_000 });
    const failed = (error: Error) => callback(error, null);
    const tooLate = setTimeout(() => {
      socket.destroy(new errors.ConnectTimeoutError(`No connection to ${options.hostname} within ${CONNECT_MS / 1000} seconds`));
    }, CONNECT_MS);
    socket.once('close', () => clearTimeout(tooLate));
    socket.once('error', failed);
    socket.once('connect', () => {
      clearTimeout(tooLate);
      socket.off('error', failed);
      if (encrypted) encrypt({ ...options, httpSocket: socket }, callback);
      else callback(null, socket);
    });
  };
}

const agent = (): Agent => (root.__flujoFleetPatientAgent ??= new Agent({ ...PATIENT_TIMEOUTS, connect: soonConnected() }));

/**
 * The connections to one machine by its key. Each machine has its own, so a connection proved for one machine never
 * carries a call for another, and every new connection asks for the proof again.
 */
function peerAgent(peerKey: string): Agent {
  const agents = (root.__flujoFleetPeerAgents ??= new Map());
  const known = agents.get(peerKey);
  if (known) return known;
  const secureContext = tls.createSecureContext({ ca: machineIssuer(peerKey), minVersion: 'TLSv1.3' });
  const made = new Agent({
    ...PATIENT_TIMEOUTS,
    connect: soonConnected({ secureContext, rejectUnauthorized: true, checkServerIdentity: () => undefined, maxCachedSessions: 0 }),
  });
  agents.set(peerKey, made);
  return made;
}

/** undici's own Response class: the same fetch Response, typed by undici's copy of the web types. */
function isResponse(value: unknown): value is Response {
  return typeof value === 'object' && value !== null && 'status' in value && 'headers' in value && 'body' in value;
}

export const patientFetch: FleetFetch = async (input, { peerKey, ...init } = {}) => {
  const answer: unknown = await undiciFetch(input as UndiciInput, { ...(init as UndiciInit), dispatcher: peerKey ? peerAgent(peerKey) : agent() });
  if (!isResponse(answer)) throw new TypeError('The fleet transport answered without a response.');
  return answer;
};
