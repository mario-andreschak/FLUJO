import type { FleetLinkRecord } from '@/shared/types/fleet';
import { lookAtAppsOf, startAppsOf } from '@/backend/services/mcp/startAppsOf';
import { createLogger } from '@/utils/logger';
import { noteIncomingCall, onFleetActivity } from './activity';
import { noteLinkProblem, noteLinkSeen, passOn } from './client';
import { runFleetRpc } from './dispatch';
import { FleetError, problemFrom } from './errors';
import { startFleetEvents, subscribeFleetEvents } from './events';
import { getThisMachine, thisMachineId } from './identity';
import {
  answeringCall, ensureInboxKeeper, inboxWanted, postReplyChunks, runningInboxKeepers, stopInboxKeeper, streamReply, wasNeverDelivered,
  type InboxKeeperDeps, type ReplyTarget,
} from './inbox';
import { sendAnswersLeft } from './askForMatters';
import { startIntroductions, stopIntroductions } from './introductions';
import { startKeepingInStep, stopKeepingInStep } from './keepInStep';
import { registerJoinInvite } from './invites';
import { sweepAllKeptAppCalls } from './keptAppCalls';
import { acceptRelink, acceptUnlinkNotice, askMachinesThatAreComingBack } from './links';
import { machineThatMayReturn, readActiveLink, readAllLinks } from './linkStore';
import { patientFetch, type FleetFetch } from './patientFetch';
import { pullingFetch } from './pull';
import { startReach, stopReach } from './reach';
import { lookRegularly } from './regularLook';
import { lookAfterFleetKey } from './sealing';
import { verifyFleetRequest } from './signing';
import { asksToConnectAgain, parseRpcRequest, RPC_PATH, type FleetRpcEnvelope } from './wire';

const log = createLogger('backend/services/fleet/runtime');

/**
 * Fleet work that runs while FLUJO runs: the join invite a cloud machine was started with, the reverse inboxes
 * this machine keeps open on peers that cannot call it, introducing and naming linked machines, keeping linked machines in step, and giving Fleet's
 * keys stronger protection once a key store appears. Started once per process from instrumentation; starting it again
 * does nothing.
 */

const RECHECK_MS = 30_000;
const ACTIVITY_RECHECK_MS = 5_000;

interface RuntimeGlobals {
  started: boolean;
  activityChecked: Map<string, number>;
  timers: Array<ReturnType<typeof setInterval>>;
  unsubscribe: Array<() => void>;
  fetcher?: FleetFetch;
}

const globals = globalThis as typeof globalThis & { __flujoFleetRuntime?: RuntimeGlobals };
const shared = (): RuntimeGlobals => (globals.__flujoFleetRuntime ??= { started: false, timers: [], unsubscribe: [], activityChecked: new Map() });
const transport = (): FleetFetch => pullingFetch(shared().fetcher ?? patientFetch);

/** Lets tests carry inbox traffic without a network. */
export function setRuntimeTransportForTests(fetcher: typeof fetch | undefined): void {
  shared().fetcher = fetcher;
}

function idOf(body: string): string | null {
  try {
    const id = (JSON.parse(body) as { id?: unknown }).id;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

/**
 * Runs one call that arrived through an inbox this machine keeps on `holder`, and posts the answer back there. A call
 * signed for a third machine is passed on to it (this machine is a relay for `holder`); when it cannot be, the
 * problem says the call never left here.
 */
export async function answerInboxCall(envelope: FleetRpcEnvelope, holder: ReplyTarget): Promise<void> {
  const fetcher = transport();
  const id = idOf(envelope.body);
  if (!id) {
    log.warn(`A call without an id arrived through the open line on ${holder.machineId}; it cannot be answered.`);
    return;
  }
  const abort = new AbortController();
  const answered = answeringCall(id, holder, abort, fetcher);
  try {
    await answerCall(id, envelope, holder, abort, fetcher);
  } finally {
    answered();
  }
}

async function answerCall(id: string, envelope: FleetRpcEnvelope, holder: ReplyTarget, abort: AbortController, fetcher: FleetFetch): Promise<void> {
  let response: Response;
  try {
    const verified = await verifyFleetRequest({ method: 'POST', path: RPC_PATH, headers: envelope.headers, body: envelope.body },
      { relay: true, takesUp: asksToConnectAgain(envelope.body) });
    const rpc = parseRpcRequest(envelope.body);
    const me = await thisMachineId();
    if (verified.to !== me) {
      if (rpc.relayTo !== verified.to) throw FleetError.of('INVALID_REQUEST', 'This call was meant for another machine.');
      response = await passOn(verified.to, envelope, rpc, abort.signal);
    } else {
      if (rpc.relayTo && rpc.relayTo !== me) throw FleetError.of('INVALID_REQUEST', 'This call names another machine to pass it to.');
      if (!rpc.background) noteIncomingCall(verified.from);
      response = await runFleetRpc(rpc, verified.link, abort.signal, { onUnlinkNotice: acceptUnlinkNotice, onRelink: acceptRelink });
    }
  } catch (error) {
    await postReplyChunks(holder, [{ id, seq: 0, problem: problemFrom(error), ...(wasNeverDelivered(error) ? { undelivered: true } : {}) }], fetcher);
    return;
  }
  await streamReply(id, response, holder, fetcher, abort);
}

function keeperDeps(): InboxKeeperDeps {
  return {
    fetcher: transport(),
    handleCall: answerInboxCall,
    async stillWanted(machineId) {
      const link = await machineThatMayReturn(machineId);
      if (!link) return { wanted: false };
      const me = await getThisMachine();
      return { wanted: inboxWanted(link, me.card), link };
    },
    onConnected(machineId) {
      void machineThatMayReturn(machineId).then(async link => {
        if (link?.revokedAt) await acceptRelink(link);
        if (link) noteLinkSeen(link, 'direct');
      }).catch(error => log.warn(`Could not note that the open line to ${machineId} is there`, error));
    },
    onProblem(machineId, error) {
      void readActiveLink(machineId).then(link => {
        if (!link) return;
        log.warn(`The open line to ${machineId} is down: ${error.problem.message}`, error.problem.detail ?? '');
        noteLinkProblem(link, error.problem, error.problem.code === 'PEER_UNREACHABLE');
      }).catch(() => undefined);
    },
  };
}

/** Opens the inboxes that are wanted now and stops the ones that are not. */
export async function reconsiderInboxes(now = Date.now()): Promise<string[]> {
  const links = (await readAllLinks()).filter(link => !link.revokedAt || link.ended?.by === 'there');
  const running = new Set(runningInboxKeepers());
  if (links.length === 0) {
    for (const machineId of running) stopInboxKeeper(machineId);
    return [];
  }
  const me = await getThisMachine();
  const wanted = links.filter((link: FleetLinkRecord) => inboxWanted(link, me.card, now)).map(link => link.machineId);
  for (const machineId of running) if (!wanted.includes(machineId)) stopInboxKeeper(machineId);
  const deps = keeperDeps();
  for (const machineId of wanted) ensureInboxKeeper(machineId, deps);
  return wanted;
}

function reconsiderSoon(): void {
  void reconsiderInboxes().catch(error => log.warn('Could not check which open lines to keep', error));
}

/** Starts the fleet runtime once per process. Throws when the join invite cannot be kept (instrumentation tries again). */
export async function startFleetRuntime(): Promise<void> {
  const state = shared();
  if (state.started) return;
  void startFleetEvents();
  const join = await registerJoinInvite();
  if (join === 'registered') log.info('Fleet: waiting for the machine that created this one to link (its join code works until FLUJO_FLEET_JOIN_EXPIRES_AT, 30 minutes at most)');
  state.started = true;
  state.unsubscribe.push(subscribeFleetEvents(event => {
    if (event.kind === 'machine.linked' || event.kind === 'machine.unlinked') reconsiderSoon();
    if ((event.kind === 'machine.reachable' || event.kind === 'machine.linked') && event.machineId) {
      void startAppsOf(event.machineId).catch(error => log.warn('Could not start the apps of a machine that is back', error));
    }
    if (event.kind === 'machine.unlinked' && event.machineId) {
      void lookAtAppsOf(event.machineId).catch(error => log.warn('Could not look at the apps of a machine that is gone', error));
    }
  }));
  state.unsubscribe.push(onFleetActivity(machineId => {
    if (runningInboxKeepers().includes(machineId)) return;
    const now = Date.now();
    if (now - (state.activityChecked.get(machineId) ?? 0) < ACTIVITY_RECHECK_MS) return;
    state.activityChecked.set(machineId, now);
    reconsiderSoon();
  }));
  const protectKey = () => lookAfterFleetKey().catch(error => {
    log.warn('Could not check how Fleet\'s keys are protected', error);
    throw error;
  });
  state.timers.push(
    lookRegularly(RECHECK_MS, async () => {
      reconsiderSoon();
      return (await readAllLinks()).some(link => !link.revokedAt) ? 'something' : 'nothing';
    }),
    lookRegularly(RECHECK_MS, protectKey),
    lookRegularly(RECHECK_MS, async () => await askMachinesThatAreComingBack() > 0 ? 'something' : 'nothing'),
    lookRegularly(RECHECK_MS, async () => await sweepAllKeptAppCalls() ? 'something' : 'nothing'),
  );
  reconsiderSoon();
  void protectKey().catch(() => undefined);
  void startReach().catch(error => log.warn('Could not start what lets other FLUJOs reach this one', error));
  startIntroductions();
  startKeepingInStep();
  void sendAnswersLeft().catch(error => log.warn('Could not go on with the answers for linked machines; opening the chats does', error));
}

/** Stops everything the runtime started (tests, and a FLUJO shutting down). */
export function stopFleetRuntime(): void {
  const state = shared();
  for (const timer of state.timers.splice(0)) clearInterval(timer);
  for (const unsubscribe of state.unsubscribe.splice(0)) unsubscribe();
  for (const machineId of runningInboxKeepers()) stopInboxKeeper(machineId);
  stopIntroductions();
  stopKeepingInStep();
  void stopReach().catch(error => log.warn('Could not stop what lets other FLUJOs reach this one', error));
  state.started = false;
}
