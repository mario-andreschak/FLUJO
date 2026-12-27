import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import { FleetError } from './errors';
import { isFleetLoopbackRequest } from './internalAuth';
import { readActiveLink, readAllLinks } from './linkStore';
import { readFleetState, updateFleetState } from './store';
import { fleetProblemResponse } from './wire';

const log = createLogger('backend/services/fleet/relayTokens');

/**
 * Tokens that a model or tool server created by "use here" sends to this FLUJO's relay routes
 * (`/api/fleet/machines/[machineId]/v1/*` and `/mcp/[server]`). Only hashes are kept; each token works for one
 * machine and belongs to the one model or tool server it was made for. Using that item again replaces its token.
 * The model or tool server keeps its token encrypted like any key.
 */

const STATE = 'relay.json';
const PREFIX = 'flujo-fleet-relay-';

/**
 * What "use here" made with a token, in the workspace it was made in: a model by its id, or the tool server that
 * points at the relay of the other machine's tool server `id`, whatever it is called here.
 */
export interface RelayTokenHolder {
  workspace: string;
  kind: 'model' | 'tool-server';
  id: string;
  /** Whether that tool server reaches every file of its machine, as the machine said when "use here" was pressed. */
  wholeComputer?: boolean;
}

/** A token saved before tokens belonged to one model or tool server has no holder and no longer works. */
interface StoredRelayToken {
  hash: string;
  machineId: string;
  createdAt: string;
  holder?: RelayTokenHolder;
}

type RelayToken = Required<StoredRelayToken>;

interface RelayState {
  tokens: StoredRelayToken[];
}

const EMPTY: RelayState = { tokens: [] };

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

const isHeld = (entry: StoredRelayToken): entry is RelayToken => Boolean(entry.holder);

const heldBy = (entry: StoredRelayToken, machineId: string, holder: RelayTokenHolder) => entry.machineId === machineId
  && entry.holder?.workspace === holder.workspace && entry.holder.kind === holder.kind && entry.holder.id === holder.id;

function changeTokens(change: (tokens: StoredRelayToken[]) => StoredRelayToken[]): Promise<void> {
  return updateFleetState<RelayState, void>(STATE, EMPTY, ({ tokens }) => ({ value: { tokens: change(tokens) }, result: undefined }));
}

/**
 * Makes a new token for `holder` and hands it to `save`, which stores it in the model or tool server. Only once that
 * save worked does the token the holder had before stop working; when it fails, the new token is dropped and the
 * old one keeps working.
 */
export async function withNewRelayToken<T>(machineId: string, holder: RelayTokenHolder, save: (token: string) => Promise<T>): Promise<T> {
  const token = PREFIX + randomBytes(32).toString('base64url');
  const hash = hashOf(token);
  await changeTokens(tokens => [...tokens.filter(isHeld), { hash, machineId, createdAt: new Date().toISOString(), holder }]);
  let saved: T;
  try {
    saved = await save(token);
  } catch (error) {
    await changeTokens(tokens => tokens.filter(entry => entry.hash !== hash))
      .catch(dropFailed => log.warn('A relay key nothing holds could not be dropped; nothing uses it.', dropFailed));
    throw error;
  }
  await changeTokens(tokens => tokens.filter(entry => entry.hash === hash || !heldBy(entry, machineId, holder)));
  return saved;
}

/** Whether what is saved here still has a key its relay accepts while the machine is connected. */
export async function hasRelayToken(machineId: string, holder: RelayTokenHolder): Promise<boolean> {
  return (await readFleetState<RelayState>(STATE, EMPTY)).tokens.some(entry => heldBy(entry, machineId, holder));
}

/** Retires the token of `holder`, whose model or tool server is gone or points elsewhere now. */
export async function retireRelayToken(machineId: string, holder: RelayTokenHolder): Promise<void> {
  await changeTokens(tokens => tokens.filter(entry => !heldBy(entry, machineId, holder)));
}

const isDisconnected = async (machineId: string) => (await readAllLinks()).some(link => link.machineId === machineId && link.revokedAt);
/** Whether a tool server used here from another machine reaches every file there; nothing when that machine never said. */
export async function relayedServerReachesAll(machineId: string, server: string): Promise<boolean | undefined> {
  const { tokens } = await readFleetState<RelayState>(STATE, EMPTY);
  const holder: RelayTokenHolder = { workspace: getCurrentWorkspace(), kind: 'tool-server', id: server };
  return tokens.findLast(entry => heldBy(entry, machineId, holder))?.holder?.wholeComputer;
}

/** Every list of its tool servers says it anew, so a key made before a machine said so, or before a change there, is right again. */
export async function noteWhatReachesAll(machineId: string, tools: readonly { name: string; wholeComputer?: boolean }[]): Promise<void> {
  const withNews = (entry: StoredRelayToken): StoredRelayToken => {
    if (entry.machineId !== machineId || entry.holder?.kind !== 'tool-server') return entry;
    const wholeComputer = tools.find(({ name }) => name === entry.holder?.id)?.wholeComputer;
    return wholeComputer === undefined || wholeComputer === entry.holder.wholeComputer ? entry : { ...entry, holder: { ...entry.holder, wholeComputer } };
  };
  const { tokens } = await readFleetState<RelayState>(STATE, EMPTY);
  if (tokens.some(entry => withNews(entry) !== entry)) await changeTokens(now => now.map(withNews));
}

function bearerOf(request: Request): string {
  return /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
}

/** Throws NOT_LINKED or NOT_USED_HERE unless the request carries a relay token issued for `machineId`; answers that token. */
export async function assertRelayToken(request: Request, machineId: string): Promise<RelayToken> {
  const token = bearerOf(request);
  if (token.startsWith(PREFIX) && !await isDisconnected(machineId)) {
    const hash = Buffer.from(hashOf(token), 'hex');
    const { tokens } = await readFleetState<RelayState>(STATE, EMPTY);
    const found = tokens.filter(isHeld).find(entry => entry.machineId === machineId && timingSafeEqual(Buffer.from(entry.hash, 'hex'), hash));
    if (found) return found;
  }
  if (!await readActiveLink(machineId)) throw FleetError.of('NOT_LINKED', 'This machine is not connected.', { action: 'Connect it again on the page Machines.' });
  throw FleetError.of('NOT_USED_HERE', 'This relay only answers AI models and apps that were set up on the page Machines.', {
    action: 'Use the machine\'s model or app again on the page Machines.',
  });
}

/** Forgets every relay token of a machine that does not come back. A disconnected one keeps them: they work only while it is connected. */
export async function forgetRelayTokens(machineId: string): Promise<void> {
  await changeTokens(tokens => tokens.filter(entry => entry.machineId !== machineId));
}

/** The relay routes "use here" points models and tool servers at; the captured part is the machine they reach. */
const RELAY_ROUTE = /^\/api\/fleet\/machines\/([^/]+)\/(?:v1\/models|v1\/responses(?:\/[^/]+\/cancel)?|mcp\/[^/]+)$/;
const MACHINE_ID = /^m_[a-z2-7]{26}$/;

export type FleetRelayCheck =
  | { kind: 'none' }
  | { kind: 'relay'; machineId: string }
  | { kind: 'refused'; response: Response };

/**
 * For `src/proxy.ts` and the handler boundary (`src/app/api/_workspace.ts`): a call to a relay route that carries a
 * relay token is FLUJO calling itself for a model or tool server "use here" made. It is admitted on its token alone
 * (owner sign-in and multi-user accounts do not apply to it), only from this computer, and only while the token is
 * still kept. `none` leaves every other request to the usual checks.
 */
export async function checkFleetRelayRequest(request: Request): Promise<FleetRelayCheck> {
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return { kind: 'none' };
  }
  const machineId = RELAY_ROUTE.exec(pathname)?.[1];
  if (!machineId || !bearerOf(request).startsWith(PREFIX)) return { kind: 'none' };
  try {
    if (!MACHINE_ID.test(machineId)) throw FleetError.of('INVALID_REQUEST', 'That is not a machine id.', { detail: machineId.slice(0, 80) });
    if (!isFleetLoopbackRequest(request)) {
      throw FleetError.of('SCOPE_DENIED', 'This relay only answers FLUJO itself, on this computer.', {
        action: 'Pick the machine\'s model or app inside FLUJO instead of calling the relay from outside.',
      });
    }
    await assertRelayToken(request, machineId);
    return { kind: 'relay', machineId };
  } catch (error) {
    return { kind: 'refused', response: fleetProblemResponse(error) };
  }
}
