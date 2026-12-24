import type { FleetMachineView } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { accountViewsKeptFresh } from './accounts';
import { subscribeFleetEvents } from './events';
import { getThisMachine } from './identity';
import { listLinks } from './links';
import { machineView } from './overview';

const log = createLogger('backend/services/fleet/watching');

/**
 * While a Fleet page is open somewhere, FLUJO asks the linked machines and the provider accounts how they are: once
 * for all open pages, with longer and longer pauses while the answers stay the same. The pages read the picture again
 * when an answer is different. Without an open page, a linked machine or an account nobody is asked.
 */
const FIRST_PAUSE_MS = 30_000;
const LONGEST_PAUSE_MS = 5 * 60_000;

interface Watching {
  pages: number;
  pauseMs: number;
  answers?: string;
  asking: boolean;
  timer?: ReturnType<typeof setTimeout>;
  stopListening?: () => void;
}

const globals = globalThis as typeof globalThis & { __flujoFleetWatching?: Watching };
const watching = (): Watching => (globals.__flujoFleetWatching ??= { pages: 0, pauseMs: FIRST_PAUSE_MS, asking: false });

/** What a machine says about itself, without the times that are different on every answer. */
function lasting({ lastSeenAt: _seen, routes: _routes, slowDescriptionAt: _slow, ...view }: FleetMachineView) {
  return view;
}

async function answers(): Promise<string | null> {
  const links = await listLinks();
  const accounts = await accountViewsKeptFresh();
  if (links.length === 0 && accounts.length === 0) return null;
  const { card } = await getThisMachine();
  const machines = await Promise.all(links.map((link) => machineView(link, card.publicKey)));
  return JSON.stringify([machines.map(lasting), accounts.map(({ checkedAt: _checked, balanceReadAt: _read, reading: _reading, ...account }) => account)]);
}

async function ask(state: Watching): Promise<void> {
  if (state.asking) return;
  state.asking = true;
  let somebodyToAsk = true;
  try {
    const now = await answers();
    somebodyToAsk = now !== null;
    const different = state.answers !== undefined && now !== null && now !== state.answers;
    state.answers = now ?? undefined;
    state.pauseMs = different ? FIRST_PAUSE_MS : Math.min(LONGEST_PAUSE_MS, state.pauseMs * 2);
    if (different) tellChangeEverywhere('fleet');
  } catch (error) {
    log.warn('Could not ask the linked machines how they are; trying again later', error);
  } finally {
    state.asking = false;
  }
  if (somebodyToAsk) askLater(state);
}

function askLater(state: Watching): void {
  if (state.pages === 0) return;
  clearTimeout(state.timer);
  state.timer = setTimeout(() => { void ask(state); }, state.pauseMs);
  state.timer.unref?.();
}

function askSoon(state: Watching): void {
  state.pauseMs = FIRST_PAUSE_MS;
  askLater(state);
}

/** Counts one open Fleet page; the returned function ends that. */
export function watchMachines(): () => void {
  const state = watching();
  state.pages += 1;
  state.stopListening ??= subscribeFleetEvents((event) => {
    if (event.kind === 'machine.linked') askSoon(state);
  });
  askSoon(state);
  let watched = true;
  return () => {
    if (!watched) return;
    watched = false;
    state.pages -= 1;
    if (state.pages > 0) return;
    clearTimeout(state.timer);
    state.stopListening?.();
    globals.__flujoFleetWatching = undefined;
  };
}
