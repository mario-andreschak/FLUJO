// One question to an AI or agent of a linked machine, until that machine has said how it ended: also when the line
// breaks, that machine is off for a while, or this FLUJO was closed meanwhile (docs/features/fleet.md).
import { setTimeout as pause } from 'node:timers/promises';
import { v4 as uuidv4 } from 'uuid';
import { tryAgainMs } from '@/backend/services/a2a/client';
import type { FleetResponseOutcome } from '@/backend/services/model/adapters/fleetResponsesClient';
import { FleetModelError, unfinishedRun } from '@/backend/services/model/adapters/fleetModelError';
import { FLEET_ASK_NOT_KNOWN, type FleetErrorText } from '@/shared/fleetModels';
import { fleetReachability } from './client';
import { endsByItself } from './errors';
import { getLink } from './links';
import { whenBack } from './whenBack';

const LOOK_AGAIN_MS = 1_000;

export const newAskNumber = (): string => `resp_${uuidv4().replace(/-/g, '')}`;

export interface EndedOutcome {
  ended: boolean;
  responseId?: string;
  mark?: { kept?: boolean; conversationId?: string };
}

export interface QuestionThere<Outcome extends EndedOutcome = FleetResponseOutcome> {
  machine: { id: string; name: string };
  /** Its number there. */
  id: string;
  /** Missing when only what became of an earlier question counts. */
  body?: Record<string, unknown>;
  /** It was asked before and may have arrived. */
  isAsked?: boolean;
  /** That machine keeps its run. */
  isKept?: boolean;
  /** An agent there, which always has its tools. */
  isAgent: boolean;
  /** Only an AI answers there, so it can be asked again and again. */
  changesNothing?: boolean;
  signal?: AbortSignal;
  /** False: without that machine somebody else answers. */
  waits: boolean;
  maxWaitMs?: number;
  /**
   * Asks, or with no `body` only for what became of it, and reads the answer as far as it comes. That machine tells it
   * from its beginning each time. Call `heard` as soon as it answers.
   */
  send(id: string, body: Record<string, unknown> | undefined, heard: () => void): Promise<Outcome>;
  /** Grows with everything that was not known here before. */
  news(): number;
  onKept?(id: string): void;
  /** `why` it cannot answer: it does not have to be off, it can also be locked. Said again when that becomes another reason. */
  onReachable(isReachable: boolean, why?: FleetErrorText): void;
  /** Throws when nobody waits any more. */
  whileAway?(): void;
}

const isNoAnswer = (error: unknown): boolean => error instanceof FleetModelError && error.text.code === 'fleet-problem' && endsByItself(error.code) === true;

/** A machine whose clock differs refuses a call before it looks at it, and only a person can set the clock. */
const neverBegan = (error: unknown): boolean => error instanceof FleetModelError && (error.isUndelivered || error.code === 'CLOCK_SKEW');

const isBusyThere = (error: unknown): boolean => error instanceof FleetModelError && error.text.code !== 'fleet-problem'
  && error.status !== undefined && (error.status === 429 || error.status >= 500);

/** Its person has to unlock it. */
const isLockedThere = (error: unknown): boolean => error instanceof FleetModelError && error.status === 423;

const reasonOf = (why: FleetErrorText | undefined): string | undefined => why?.code === 'fleet-problem' ? why.problem : why?.code;

async function wasHeardSince(machineId: string, since: number): Promise<boolean> {
  const link = await getLink(machineId);
  const { lastSeenAt } = link ? fleetReachability(link) : {};
  return lastSeenAt !== undefined && Date.parse(lastSeenAt) > since;
}

export async function waitForMachine(
  machineId: string,
  waitMs: number,
  options: { isThere?: boolean; signal?: AbortSignal; whileAway?: () => void; unref?: boolean } = {},
): Promise<void> {
  const { isThere = false, signal, whileAway, unref = false } = options;
  const since = Date.now();
  const cameBack = new AbortController();
  const stopListening = isThere ? () => undefined : whenBack(machineId)(() => cameBack.abort());
  const wake = signal ? AbortSignal.any([signal, cameBack.signal]) : cameBack.signal;
  try {
    for (let left = waitMs; left > 0; left -= LOOK_AGAIN_MS) {
      await pause(Math.min(left, LOOK_AGAIN_MS), undefined, { signal: wake, ...(unref ? { ref: false } : {}) })
        .catch(() => signal?.throwIfAborted());
      if (cameBack.signal.aborted) return;
      whileAway?.();
      if (!isThere && await wasHeardSince(machineId, since)) return;
    }
  } finally {
    stopListening();
  }
}

export async function askUntilEnded<Outcome extends EndedOutcome = FleetResponseOutcome>(question: QuestionThere<Outcome>): Promise<Outcome> {
  const { machine, body, signal } = question;
  let { id, isKept = false } = question;
  let mayHaveArrived = question.isAsked === true;
  let lastHeard: Outcome | undefined;
  let failures = 0;
  let isAway = false;
  let saidWhy: string | undefined;
  const heard = () => {
    failures = 0;
    if (isAway) question.onReachable(true);
    isAway = false;
  };
  const rest = (isThere: boolean) => waitForMachine(
    machine.id,
    Math.min(question.maxWaitMs ?? Infinity, tryAgainMs(failures)),
    { isThere, signal, whileAway: question.whileAway },
  );
  for (let askedAnew = 0; ;) {
    const known = question.news();
    const onlyAsksAfterIt = mayHaveArrived && !question.changesNothing;
    let isThere = false;
    let isLocked = false;
    let why: FleetErrorText | undefined;
    try {
      const outcome = await question.send(id, onlyAsksAfterIt ? undefined : body, heard);
      if (outcome.ended) return outcome;
      mayHaveArrived = true;
      if (outcome.responseId) lastHeard = outcome;
      if (outcome.mark?.kept && !isKept) {
        isKept = true;
        question.onKept?.(id);
      }
    } catch (error) {
      signal?.throwIfAborted();
      const isUnknown = error instanceof FleetModelError && error.code === FLEET_ASK_NOT_KNOWN;
      if (onlyAsksAfterIt && error instanceof FleetModelError && (isUnknown || (error.status === 400 && error.text.code === 'refused'))) {
        if (isKept) throw unfinishedRun('run-gone', machine);
        const hadNoTools = lastHeard !== undefined && !question.isAgent && !lastHeard.mark?.conversationId;
        const neverArrived = isUnknown && !lastHeard;
        if (!neverArrived && !hadNoTools) throw unfinishedRun('cut-off', machine);
        if (!body) throw error;
        mayHaveArrived = false;
        if (lastHeard) {
          id = newAskNumber();
          lastHeard = undefined;
          failures = askedAnew += 1;
          await rest(true);
        }
        continue;
      }
      isLocked = isLockedThere(error);
      if (error instanceof FleetModelError) why = error.text;
      isThere = isLocked || isBusyThere(error);
      if (!isNoAnswer(error) && !(mayHaveArrived && isThere)) throw error;
      if (!mayHaveArrived && !neverBegan(error)) mayHaveArrived = true;
      else if (!mayHaveArrived && !question.waits) throw error;
    }
    if (question.news() > known) continue;
    failures += 1;
    if (failures > 1 && (!isThere || isLocked) && (!isAway || reasonOf(why) !== saidWhy)) {
      isAway = true;
      saidWhy = reasonOf(why);
      question.onReachable(false, why);
    }
    await rest(isThere);
  }
}
