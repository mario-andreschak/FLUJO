import { createLogger } from '@/utils/logger';
import { followWorkspaceChanges, tellChangeEverywhere } from '@/utils/workspaceChanges';
import { accountViewsKeptFresh } from './accounts';
import { getThisMachine } from './identity';
import { lastingWords } from './lastingWords';
import { listLinks } from './links';
import { machineView } from './overview';

const log = createLogger('backend/services/fleet/watching');

/**
 * While a Fleet page is open somewhere, FLUJO asks the linked machines and the provider accounts how they are: once
 * for all open pages, with longer and longer pauses while the answers stay the same. The pages read the picture again
 * when an answer is different. Without an open page, a linked machine or an account nobody is asked. What the machines
 * said last is kept, so a page that is opened or seen again hears of what changed while nobody looked.
 */
const FIRST_PAUSE_MS = 30_000;
const LONGEST_PAUSE_MS = 5 * 60_000;

interface Watching {
  pages: number;
  pauseMs: number;
  askedAt: number;
  /** When something about Fleet changed last. */
  changedAt: number;
  /** What the machines said last; `null` when there was nobody to ask. */
  answers?: string | null;
  asking: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

const globals = globalThis as typeof globalThis & { __flujoFleetWatching?: Watching };

function watching(): Watching {
  if (globals.__flujoFleetWatching) return globals.__flujoFleetWatching;
  const state: Watching = { pages: 0, pauseMs: FIRST_PAUSE_MS, askedAt: 0, changedAt: 0, asking: false };
  globals.__flujoFleetWatching = state;
  followWorkspaceChanges((topic) => {
    if (topic !== 'fleet') return;
    state.changedAt = Date.now();
    state.pauseMs = FIRST_PAUSE_MS;
    askLater(state);
  });
  return state;
}

async function answers(): Promise<string | null> {
  const links = await listLinks();
  const accounts = await accountViewsKeptFresh();
  if (links.length === 0 && accounts.length === 0) return null;
  const { card } = await getThisMachine();
  return lastingWords(await Promise.all(links.map((link) => machineView(link, card.publicKey))));
}

async function ask(state: Watching): Promise<void> {
  if (state.asking) return;
  state.asking = true;
  state.askedAt = Date.now();
  state.pauseMs = Math.min(LONGEST_PAUSE_MS, state.pauseMs * 2);
  try {
    const before = state.answers;
    state.answers = await answers();
    if (state.answers !== null && state.answers !== before) tellChangeEverywhere('fleet');
  } catch (error) {
    log.warn('Could not ask the linked machines how they are; trying again later', error);
  } finally {
    state.asking = false;
  }
  askLater(state);
}

function askLater(state: Watching): void {
  const nobodyToAsk = state.answers === null && state.changedAt < state.askedAt;
  if (state.pages === 0 || nobodyToAsk) return;
  clearTimeout(state.timer);
  state.timer = setTimeout(() => { void ask(state); }, Math.max(0, state.askedAt + state.pauseMs - Date.now()));
  state.timer.unref?.();
}

/** Counts one open Fleet page; the returned function ends that. */
export function watchMachines(): () => void {
  const state = watching();
  state.pages += 1;
  if (state.pages === 1) {
    if (state.askedAt + state.pauseMs < Date.now()) state.pauseMs = FIRST_PAUSE_MS;
    askLater(state);
  }
  let watched = true;
  return () => {
    if (!watched) return;
    watched = false;
    state.pages -= 1;
    if (state.pages === 0) clearTimeout(state.timer);
  };
}
