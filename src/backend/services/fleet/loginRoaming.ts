import type { FleetLoginEnvelope, FleetLoginPushResult } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { fleetJson } from './client';
import { FleetError, problemFrom } from './errors';
import { recordFleetEvent } from './events';
import type { FleetPrincipal } from './internalAuth';
import { getLink, updateLink } from './links';
import { type CodexLogin, envelopeOf, loginFromEnvelope, readCodexLogin, writeCodexLogin } from './codexLogin';
import { lookRegularly } from './regularLook';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { readFleetState, updateFleetState } from './stateFile';

/**
 * Codex login roaming (#1887, docs/features/fleet.md "Logins").
 *
 * OpenAI hands out a new refresh token each time a ChatGPT login refreshes and the old one stops working. If two
 * machines held the same login and both refreshed, one of them would be signed out. So one machine is the login's
 * **home** (the one that copied it out); the others hold **copies** and know their home.
 *
 * - A copy that refreshed (its `last_refresh` moved forward) sends the new login to the home.
 * - The home keeps a login only when it is newer than its own, then sends it on to every other copy.
 * - The home's own refresh is sent to every copy.
 * - Nobody refreshes on a timer: the watcher only reads files. A refresh token that a newer login replaced is
 *   remembered (as a hash) and never handed out again.
 *
 * The watcher runs every minute and costs one small file read while nothing changed. A failed send stays
 * pending and is tried again on the next round, so a sleeping or unreachable machine catches up when it is back.
 */

const log = createLogger('backend/services/fleet/loginRoaming');

export const LOGIN_ROAMING_INTERVAL_MS = 60_000;
const PUSH_TIMEOUT_MS = 30_000;
const USED_TOKENS_KEPT = 64;
const STATE = 'logins';

export interface CodexRoamingState {
  /** The machine that is this login's home; absent while this machine is the home. */
  home?: string;
  /** Machines holding a copy (kept by the home). */
  copies: string[];
  /** Copies that still have to receive the newest login. */
  pending: string[];
  /** Hash of the newest login this machine has handled, and of its refresh token. */
  hash?: string;
  refreshTokenHash?: string;
  refreshedAt: number;
  /** Refresh tokens (sha256) that a newer login replaced. */
  usedRefreshTokens: string[];
}

interface LoginsState {
  codex?: CodexRoamingState;
}

const EMPTY: LoginsState = {};

function fresh(): CodexRoamingState {
  return { copies: [], pending: [], refreshedAt: 0, usedRefreshTokens: [] };
}

function remember(used: string[], hash: string | undefined): string[] {
  if (!hash || used.includes(hash)) return used;
  return [...used, hash].slice(-USED_TOKENS_KEPT);
}

function isNewer(candidate: CodexLogin, than: { refreshedAt: number; hash?: string }): boolean {
  return candidate.hash !== than.hash && candidate.refreshedAt > than.refreshedAt;
}

export async function readRoamingState(): Promise<CodexRoamingState | undefined> {
  return (await readFleetState<LoginsState>(STATE, EMPTY)).codex;
}

/** Serialises every roaming step in this process: a push received while the watcher sends never interleaves. */
const steps = new Map<string, Promise<unknown>>();
const serial = <T>(task: () => Promise<T>): Promise<T> => oneAfterTheOther(steps, STATE, task);

async function changeState<R>(change: (state: CodexRoamingState) => { state: CodexRoamingState; result: R }): Promise<R> {
  return updateFleetState<LoginsState, R>(STATE, EMPTY, current => {
    const { state, result } = change(current.codex ?? fresh());
    return { state: { ...current, codex: state }, result };
  });
}

/**
 * This machine just copied its login to `machineId`, which now names this machine as the login's home: remember the
 * copy and be its home. Whether this machine may copy the login out at all is decided once, before the copy
 * (`copy.ts`, only the home or a copy whose home was unlinked).
 */
export function noteLoginCopied(machineId: string, login: CodexLogin): Promise<void> {
  return serial(() => changeState(state => ({
    state: {
      ...state,
      home: undefined,
      copies: state.copies.includes(machineId) ? state.copies : [...state.copies, machineId],
      pending: state.pending.filter(id => id !== machineId),
      hash: login.hash,
      refreshTokenHash: login.refreshTokenHash,
      refreshedAt: Math.max(state.refreshedAt, login.refreshedAt),
    },
    result: undefined,
  })));
}

/** A copy arrived from `home` (through `POST /api/fleet/receive`): store it and remember where its home is. */
export function receiveCopiedLogin(home: string, envelope: unknown): Promise<{ notice?: string }> {
  return serial(async () => {
    const login = loginFromEnvelope(envelope);
    const state = (await readRoamingState()) ?? fresh();
    if (state.usedRefreshTokens.includes(login.refreshTokenHash)) {
      throw FleetError.of('INVALID_REQUEST', 'This Codex login was already replaced by a newer one.', {
        action: 'Copy the login again from its home machine.',
      });
    }
    if (!state.home && state.copies.length > 0) {
      throw FleetError.of('LOGIN_NOT_COPYABLE', 'This machine is already the home of its own Codex login and sends it to other machines.', {
        action: 'Sign in to Codex on one machine only and copy from there.',
      });
    }
    await writeCodexLogin(login.bytes, true);
    await changeState(current => ({
      state: {
        ...current,
        home,
        copies: [],
        pending: [],
        hash: login.hash,
        refreshTokenHash: login.refreshTokenHash,
        refreshedAt: login.refreshedAt,
        usedRefreshTokens: remember(current.usedRefreshTokens, current.refreshTokenHash === login.refreshTokenHash ? undefined : current.refreshTokenHash),
      },
      result: undefined,
    }));
    await updateLink(home, link => ({ ...link, loginHomes: [...new Set([...(link.loginHomes ?? []), 'codex'])] }))
      .catch(error => log.warn('Could not mark the linked machine as the home of the Codex login', problemFrom(error)));
    startLoginRoaming();
    const name = (await getLink(home).catch(() => null))?.card.name ?? 'the machine that sent it';
    return { notice: `This machine now uses the Codex login of ${name}. When either side refreshes it, the other gets the new one within a minute.` };
  });
}

/** `POST /api/fleet/logins/codex`: a linked machine sends the login it holds. Keeps only a newer one. */
export function receiveLoginPush(principal: FleetPrincipal | null, envelope: unknown): Promise<FleetLoginPushResult> {
  return serial(async () => {
    if (!principal) throw FleetError.of('SCOPE_DENIED', 'Only a connected machine can send a login here.');
    if (!principal.scopes.includes('logins')) {
      throw FleetError.of('SCOPE_DENIED', 'That machine may not send logins here.', {
        action: 'Allow "Copy logins" for it on the page Machines here.',
      });
    }
    const state = await readRoamingState();
    const peer = principal.peerId;
    const shares = state && (state.home ? state.home === peer : state.copies.includes(peer));
    if (!state || !shares) {
      throw FleetError.of('LOGIN_NOT_COPYABLE', 'This machine does not share its Codex login with that machine.', {
        action: 'Copy the Codex login to that machine on the page Machines first.',
      });
    }
    const incoming = loginFromEnvelope(envelope);
    const mine = await readCodexLogin();
    if (mine && mine.hash === incoming.hash) return { kept: 'same' };
    if (state.usedRefreshTokens.includes(incoming.refreshTokenHash) || (mine && !isNewer(incoming, mine))) {
      if (!mine) return { kept: 'same' };
      return { kept: 'mine', login: envelopeOf(mine) };
    }
    await writeCodexLogin(incoming.bytes, Boolean(state.home));
    await changeState(current => ({
      state: {
        ...current,
        hash: incoming.hash,
        refreshTokenHash: incoming.refreshTokenHash,
        refreshedAt: incoming.refreshedAt,
        usedRefreshTokens: remember(current.usedRefreshTokens, mine?.refreshTokenHash),
        pending: current.home ? [] : current.copies.filter(id => id !== peer),
      },
      result: undefined,
    }));
    recordFleetEvent({ kind: 'copy', machineId: peer, text: 'A refreshed Codex login arrived.' });
    if (!state.home) void roamOnce().catch(error => log.warn('Sending the Codex login on failed; trying again next minute', problemFrom(error)));
    return { kept: 'sent' };
  });
}

async function push(machineId: string, login: CodexLogin): Promise<FleetLoginPushResult> {
  return fleetJson<FleetLoginPushResult>(machineId, '/api/fleet/logins/codex', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(envelopeOf(login)),
    timeoutMs: PUSH_TIMEOUT_MS,
  });
}

/**
 * The other side answered with a newer login of its own: take it when it really is newer than the login this
 * machine holds now and was never replaced. Answers the login to send on.
 */
function takeAnswer(answer: FleetLoginPushResult, from: string): Promise<CodexLogin | null> {
  return serial(async () => {
    const mine = await readCodexLogin();
    if (answer.kept !== 'mine' || !answer.login || !mine) return mine;
    const theirs = loginFromEnvelope(answer.login satisfies FleetLoginEnvelope);
    const state = (await readRoamingState()) ?? fresh();
    if (!isNewer(theirs, mine) || state.usedRefreshTokens.includes(theirs.refreshTokenHash)) return mine;
    await writeCodexLogin(theirs.bytes, Boolean(state.home));
    await changeState(current => ({
      state: {
        ...current,
        hash: theirs.hash,
        refreshTokenHash: theirs.refreshTokenHash,
        refreshedAt: theirs.refreshedAt,
        usedRefreshTokens: remember(current.usedRefreshTokens, mine.refreshTokenHash),
        pending: current.home ? [] : current.copies.filter(id => id !== from),
      },
      result: undefined,
    }));
    return theirs;
  });
}

/** Notices this machine's own refresh and answers the login to send and the machines still waiting for it. */
function notice(): Promise<{ login: CodexLogin; targets: string[] } | null> {
  return serial(async () => {
    const state = await readRoamingState();
    if (!state || (!state.home && state.copies.length === 0)) return null;
    const login = await readCodexLogin();
    if (!login) return null;
    if (login.hash !== state.hash) {
      if (login.refreshedAt < state.refreshedAt || state.usedRefreshTokens.includes(login.refreshTokenHash)) return null;
      await changeState(current => ({
        state: {
          ...current,
          hash: login.hash,
          refreshTokenHash: login.refreshTokenHash,
          refreshedAt: login.refreshedAt,
          usedRefreshTokens: remember(current.usedRefreshTokens,
            current.refreshTokenHash === login.refreshTokenHash ? undefined : current.refreshTokenHash),
          pending: current.home ? [current.home] : [...current.copies],
        },
        result: undefined,
      }));
    }
    return { login, targets: (await readRoamingState())?.pending ?? [] };
  });
}

/**
 * One round of the watcher. Sending happens outside the serial chain, so a login that arrives from the other
 * side while this machine is sending is never stuck behind it. One round runs at a time.
 */
export function roamOnce(): Promise<void> {
  roundState.round ??= round().finally(() => { roundState.round = undefined; });
  return roundState.round;
}

const roundState: { round?: Promise<void> } = {};

async function round(): Promise<void> {
  const plan = await notice();
  if (!plan) return;
  let login: CodexLogin | null = plan.login;
  for (const machineId of plan.targets) {
    if (!login) return;
    try {
      const sent: CodexLogin = login;
      const answer = await push(machineId, sent);
      login = await takeAnswer(answer, machineId);
      const delivered = answer.kept === 'mine' && login ? login.hash : sent.hash;
      await serial(() => changeState(current => ({
        state: { ...current, pending: current.hash === delivered ? current.pending.filter(id => id !== machineId) : current.pending },
        result: undefined,
      })));
    } catch (error) {
      const problem = problemFrom(error);
      log.warn('Could not send the refreshed Codex login; trying again next minute', { machineId, problem });
      recordFleetEvent({ kind: 'problem', machineId, text: 'The refreshed Codex login could not be sent yet.', problem });
    }
  }
}

const timerState = globalThis as typeof globalThis & { __flujoFleetLoginRoaming?: ReturnType<typeof setInterval> };

/** Starts the once-a-minute watcher (idempotent). It does nothing while no login is shared. */
export function startLoginRoaming(): void {
  if (timerState.__flujoFleetLoginRoaming) return;
  timerState.__flujoFleetLoginRoaming = lookRegularly(LOGIN_ROAMING_INTERVAL_MS, async () => {
    const state = await readRoamingState();
    if (!state || (!state.home && state.copies.length === 0)) return 'nothing';
    await roamOnce().catch(error => log.warn('Codex login roaming round failed; trying again next minute', problemFrom(error)));
    return 'something';
  });
}

export function stopLoginRoaming(): void {
  if (timerState.__flujoFleetLoginRoaming) clearInterval(timerState.__flujoFleetLoginRoaming);
  timerState.__flujoFleetLoginRoaming = undefined;
}
