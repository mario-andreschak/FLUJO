import { AsyncLocalStorage } from 'node:async_hooks';
import os from 'node:os';
import { CapacityWaitQueue, type CapacityRules } from './capacityWaitQueue';

/**
 * A fair line for work that shares something the machine has only so much of.
 *
 * Whoever finds no free place waits, oldest first, until there is one or until
 * the caller leaves (its signal aborts). Nobody is refused. Three rules keep a
 * line from standing still: work larger than the whole room goes ahead as soon
 * as it is alone; work started by somebody who already has a place shares that
 * place instead of waiting behind it; and when nobody comes or goes for a while
 * (a holder waits for one of the waiting, or hangs), the oldest one goes ahead.
 */
export interface WaitingLineSize {
  /** How many may work at once, read again whenever a place becomes free. Left out: one per processor, at least four. */
  places?: () => number;
  /** How many of one group may work at once. */
  placesPerGroup?: () => number;
  /** How much all of them may use together, in the unit of `size`. */
  room?: () => number;
  /** The work always comes to an end by itself, however long it takes. Then nobody goes ahead because nothing moved. */
  alwaysEnds?: boolean;
}

export interface WaitRequest {
  signal?: AbortSignal;
  group?: string;
  /** What the work is expected to use of the room. */
  size?: number;
}

/** A share of a line's room. What is under way may always use more; only newcomers wait for it. */
export interface RoomShare {
  readonly size: number;
  grow(size: number): void;
  release(): void;
}

/** A line in which nothing moved for this long lets its oldest waiter in. Places keep work fast; they must never stop it. */
const STANDSTILL_MS = 30_000;

/** How many work, and when one of them last came or went. */
interface Workers { count: number; moved: number }

const NO_PLACE = Symbol('no free place');
const GROUP_FULL = Symbol('the group has no free place');
const rules: CapacityRules = {
  waitable: refusal => refusal === NO_PLACE || refusal === GROUP_FULL,
  blocksAll: refusal => refusal === NO_PLACE,
  blocksGroup: refusal => refusal === GROUP_FULL,
};

interface HeldPlace { line: WaitingLine; open: boolean; outer?: HeldPlace }

const shared = globalThis as typeof globalThis & {
  __flujoWaitingLines?: Map<string, WaitingLine>;
  __flujoHeldPlaces?: AsyncLocalStorage<HeldPlace>;
};

/** One for all lines: Node 22 copies every such context with every promise of the process. */
const heldPlaces = shared.__flujoHeldPlaces ??= new AsyncLocalStorage();

/** Drops the places that were given back, so that work which starts further work never drags a growing chain along. */
function stillHeld(place: HeldPlace | undefined): HeldPlace | undefined {
  let held = place;
  while (held && !held.open) held = held.outer;
  if (held?.outer) held.outer = stillHeld(held.outer);
  return held;
}

export class WaitingLine {
  private readonly queue = new CapacityWaitQueue();
  private readonly groups = new Map<string, Workers>();
  private readonly everybody: Workers = { count: 0, moved: 0 };
  private used = 0;

  constructor(private readonly limits: WaitingLineSize = {}) {}

  get state() {
    return { working: this.everybody.count, waiting: this.queue.size, used: this.used };
  }

  /** Runs `task` as soon as it is its turn. */
  async run<T>(task: (share: RoomShare) => Promise<T> | T, request: WaitRequest = {}): Promise<T> {
    const { signal, group, size = 0 } = request;
    signal?.throwIfAborted();
    const outer = stillHeld(heldPlaces.getStore());
    if (this.isHeldIn(outer)) {
      const share = this.takeRoom(size);
      try { return await task(share); } finally { share.release(); }
    }
    const since = Date.now();
    const share = await this.queue.acquire(() => this.takePlace(size, group, since), { ...rules, group: () => group ?? '' }, { signal })
      .catch((refusal: unknown) => { throw signal?.aborted ? signal.reason : refusal; });
    const place: HeldPlace = { line: this, open: true, outer };
    try {
      return await heldPlaces.run(place, async () => task(share));
    } finally {
      place.open = false;
      this.count(-1, group);
      share.release();
    }
  }

  /** For work that ends in another function than it begins: resolves on its turn with the call that gives the place back. */
  take(request?: WaitRequest): Promise<() => void> {
    return new Promise((resolve, reject) => {
      this.run(() => new Promise<void>(resolve), request).catch(reject);
    });
  }

  private isHeldIn(place: HeldPlace | undefined): boolean {
    for (let held = place; held; held = held.outer) if (held.line === this) return true;
    return false;
  }

  /** Counts something that is there anyway, so that newcomers wait for its room. */
  takeRoom(size: number): RoomShare {
    let held = 0;
    let released = false;
    const share: RoomShare = {
      get size() { return held; },
      grow: more => {
        if (released) return;
        held += more;
        this.used += more;
        if (more < 0) this.queue.wake();
      },
      release: () => {
        if (released) return;
        released = true;
        this.used -= held;
        held = 0;
        this.queue.wake();
      },
    };
    share.grow(size);
    return share;
  }

  private takePlace(size: number, group: string | undefined, since: number): RoomShare {
    const { places = onePerProcessor, placesPerGroup, room, alwaysEnds } = this.limits;
    const moving = (workers: Workers) => workers.count > 0 && (alwaysEnds || Date.now() - Math.max(since, workers.moved) < STANDSTILL_MS);
    if (moving(this.everybody) && (this.everybody.count >= places() || (room !== undefined && this.used + size > room()))) throw NO_PLACE;
    const inGroup = group === undefined ? undefined : this.groups.get(group);
    if (inGroup && placesPerGroup !== undefined && moving(inGroup) && inGroup.count >= placesPerGroup()) throw GROUP_FULL;
    this.count(1, group);
    return this.takeRoom(size);
  }

  private count(change: 1 | -1, group: string | undefined): void {
    const moved = Date.now();
    this.everybody.count += change;
    this.everybody.moved = moved;
    if (group === undefined) return;
    const count = (this.groups.get(group)?.count ?? 0) + change;
    if (count) this.groups.set(group, { count, moved }); else this.groups.delete(group);
  }
}

/** The one line of this name in the process; Next.js loads the same module more than once. */
export function waitingLine(name: string, size?: WaitingLineSize): WaitingLine {
  const lines = shared.__flujoWaitingLines ??= new Map();
  let line = lines.get(name);
  if (!line) lines.set(name, line = new WaitingLine(size));
  return line;
}

export function onePerProcessor(): number {
  return Math.max(4, os.availableParallelism());
}
