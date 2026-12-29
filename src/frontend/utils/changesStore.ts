import { createAsking } from '@/frontend/chat/store/asking';

export interface SaveProblem {
  /** What FLUJO said, in its words. */
  message: string;
  /** FLUJO refused this change. Without it the save goes on by itself until FLUJO answers again. */
  refused: boolean;
}

/** What FLUJO said to a save: the item as it is saved now, what went wrong, or that somebody deleted it elsewhere. */
export type SaveAnswer<Item, Problem extends SaveProblem = SaveProblem> = { item?: Item } | { problem: Problem } | { isGone: true };

export interface ChangesView<Item, Problem extends SaveProblem = SaveProblem> {
  /** With what the person changed, saved already or not. */
  items: readonly Item[];
  isLoaded: boolean;
  /** Why the last read did not work. */
  failure?: unknown;
  problems: Readonly<Record<string, Problem>>;
  /** Somebody deleted this one elsewhere while it was changed here. */
  gone?: Item;
}

/** The saves of one item, one after the other. */
interface Turns {
  /** What the item is called by now. */
  id: string;
  last?: Promise<unknown>;
  /** Saves what waits. */
  sending?: Promise<void>;
}

const fieldsOf = <Changes extends object>(changes: Changes, wanted: (field: keyof Changes, value: unknown) => boolean): Changes =>
  Object.fromEntries(Object.entries(changes).filter(([field, value]) => wanted(field as keyof Changes, value))) as Changes;

const hasAny = (changes: object) => Object.keys(changes).length > 0;

function moveKey<Value>(all: Map<string, Value>, from: string, to: string): void {
  const value = all.get(from);
  all.delete(from);
  if (value !== undefined) all.set(to, value);
}

/**
 * A list a person changes. Changes show at once and are saved one after the other. While FLUJO is away they wait and go
 * on by themselves, also when the page is left. What FLUJO refused does not hold back the changes made after it.
 */
export abstract class ChangesStore<Item, Changes extends object, Problem extends SaveProblem = SaveProblem, More extends object = object> {
  protected saved: Item[] = [];
  protected readonly waiting = new Map<string, Changes>();
  protected readonly refused = new Map<string, { changes: Changes; problem: Problem }>();
  /** Changes nobody answered to. They go on waiting. */
  private readonly unanswered = new Map<string, Problem>();
  private readonly touched = new Map<string, Item>();
  private readonly turns = new Map<string, Turns>();
  private saves = 0;
  private reads = 0;
  private shownRead = 0;
  private underWay = 0;
  private isTryingAgain = false;
  private readonly asking = createAsking();
  private readonly listeners = new Set<() => void>();

  private view: ChangesView<Item, Problem> & More;

  protected constructor(more: More) {
    this.view = { items: [], isLoaded: false, problems: {}, ...more };
  }

  protected abstract idOf(item: Item): string;
  protected isSameItem(saved: Item, other: Item): boolean {
    return this.idOf(saved) === this.idOf(other);
  }
  protected abstract read(): Promise<Item[]>;
  protected abstract save(id: string, changes: Changes): Promise<SaveAnswer<Item, Problem>>;
  /** The list with a change that is not saved yet. */
  protected abstract withChanges(items: readonly Item[], id: string, changes: Changes): Item[];
  /** The list after a save. */
  protected abstract withSaved(items: Item[], id: string, changes: Changes, item: Item | undefined): Item[];

  getView = (): ChangesView<Item, Problem> & More => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** What the list shows on top of what is saved. */
  protected shownChanges(): Iterable<[string, Changes]> {
    return [...[...this.refused].map(([id, { changes }]): [string, Changes] => [id, changes]), ...this.waiting];
  }

  protected showMore(more: Partial<More>): void {
    this.view = { ...this.view, ...more };
    this.show();
  }

  protected show(next: Partial<Omit<ChangesView<Item, Problem>, 'items' | 'problems'>> = {}): void {
    const items = [...this.shownChanges()].reduce<Item[]>((shown, [id, changes]) => this.withChanges(shown, id, changes), this.saved);
    const refusals = [...this.refused].map(([id, { problem }]) => [id, problem]);
    this.view = { ...this.view, ...next, items, problems: Object.fromEntries([...refusals, ...this.unanswered]) };
    this.listeners.forEach(listener => listener());
  }

  protected get isSaving(): boolean {
    return this.underWay > 0 || this.turns.size > 0 || (this.waiting.size > 0 && this.unanswered.size === 0);
  }

  /** Several may run at once. What was read before the list on the screen is old by the time it arrives. */
  load = async (): Promise<boolean> => {
    let savesBefore: number;
    let read: number;
    let saved: Item[];
    do {
      savesBefore = this.saves;
      read = this.reads += 1;
      try {
        saved = await this.read();
      } catch (failure) {
        if (read > this.shownRead) this.show({ failure });
        return false;
      }
    } while (savesBefore !== this.saves);
    if (read < this.shownRead) return true;
    this.shownRead = read;
    this.saved = saved;
    const gone = this.view.gone && this.saved.some(item => this.isSameItem(item, this.view.gone!))
      ? undefined
      : this.view.gone;
    this.show({ isLoaded: true, failure: undefined, gone });
    return true;
  };

  private remember(id: string): void {
    const item = this.saved.find(saved => this.idOf(saved) === id);
    if (item) this.touched.set(id, item);
  }

  /** Shows the changes now. `flush` saves them. */
  change = (id: string, changes: Changes): void => {
    this.remember(id);
    this.waiting.set(id, { ...this.waiting.get(id), ...changes });
    const refusal = this.refused.get(id);
    if (refusal) this.refuse(id, fieldsOf(refusal.changes, field => !(field in changes)), refusal.problem);
    this.show();
  };

  private refuse(id: string, changes: Changes, problem: Problem): void {
    if (hasAny(changes)) this.refused.set(id, { changes, problem });
    else this.refused.delete(id);
  }

  private keepWaiting(id: string, changes: Changes): void {
    if (hasAny(changes)) this.waiting.set(id, changes);
    else this.waiting.delete(id);
  }

  /** Fields that only work together: they show once they are saved, and what waits stays as it is. */
  saveTogether = (id: string, changes: Changes): Promise<{ id: string; problem?: Problem }> => this.inTurn(id, async now => {
    this.remember(now);
    const answer = await this.ask(now, changes);
    if ('problem' in answer) return { id: now, problem: answer.problem };
    if (!('isGone' in answer)) return { id: this.take(now, changes, answer.item) };
    await this.leave(now);
    return { id: now };
  });

  /** Waits for the saves of the item that are on their way. `work` hears what the item is called then. */
  protected inTurn<Result>(id: string, work: (id: string) => Promise<Result>): Promise<Result> {
    const turns: Turns = this.turns.get(id) ?? { id };
    this.turns.set(id, turns);
    const result = turns.last ? turns.last.then(() => work(turns.id)) : work(id);
    const done = () => { if (turns.last === last) this.turns.delete(turns.id); };
    const last = result.then(done, done);
    turns.last = last;
    return result;
  }

  forgetGone = (): void => this.show({ gone: undefined });

  /** Tries once to save what waits. What does not get through is tried again by itself. */
  flush = async (): Promise<void> => {
    await this.sendAll();
    if (this.waiting.size) void this.tryAgain();
  };

  private sendAll(): Promise<unknown> {
    return Promise.all([...this.waiting.keys()].map(id => this.send(id)));
  }

  private async tryAgain(): Promise<void> {
    if (this.isTryingAgain) return;
    this.isTryingAgain = true;
    for (let attempt = 0; this.waiting.size; attempt += 1) {
      await this.asking.pause(attempt);
      await this.sendAll();
    }
    this.isTryingAgain = false;
  }

  private async ask(id: string, changes: Changes): Promise<SaveAnswer<Item, Problem>> {
    this.underWay += 1;
    try {
      return await this.save(id, changes);
    } finally {
      this.underWay -= 1;
    }
  }

  /** Everything known under the old id belongs to the new one. */
  protected follow(from: string, to: string): void {
    moveKey(this.waiting, from, to);
    moveKey(this.refused, from, to);
    moveKey(this.unanswered, from, to);
    moveKey(this.touched, from, to);
    const turns = this.turns.get(from);
    if (turns) turns.id = to;
    moveKey(this.turns, from, to);
  }

  private take(id: string, changes: Changes, item: Item | undefined): string {
    this.saves += 1;
    this.saved = this.withSaved(this.saved, id, changes, item);
    const savedId = item ? this.idOf(item) : id;
    if (savedId !== id) this.follow(id, savedId);
    if (this.waiting.has(savedId)) {
      if (item) this.touched.set(savedId, item);
    } else {
      this.touched.delete(savedId);
    }
    this.show();
    return savedId;
  }

  private async leave(id: string): Promise<void> {
    const gone = this.saved.find(item => this.idOf(item) === id) ?? this.touched.get(id);
    this.waiting.delete(id);
    this.refused.delete(id);
    this.unanswered.delete(id);
    this.touched.delete(id);
    this.saved = this.saved.filter(item => this.idOf(item) !== id);
    this.show({ gone });
    await this.load();
  }

  private send(id: string): Promise<void> {
    const running = this.turns.get(id)?.sending;
    if (running) return running;
    const saving = this.inTurn(id, now => this.saveWaiting(now));
    const turns = this.turns.get(id)!;
    turns.sending = saving.finally(() => { turns.sending = undefined; });
    return turns.sending;
  }

  private async saveWaiting(id: string): Promise<void> {
    const changes = this.waiting.get(id);
    if (!changes) return;
    const answer = await this.ask(id, changes);
    if ('isGone' in answer) {
      await this.leave(id);
      return;
    }
    const now = this.waiting.get(id) ?? {} as Changes;
    const isSame = (field: keyof Changes) => now[field] === changes[field];
    if ('problem' in answer) {
      const { problem } = answer;
      if (!problem.refused) {
        this.unanswered.set(id, problem);
        this.show();
        return;
      }
      this.unanswered.delete(id);
      this.keepWaiting(id, fieldsOf(now, field => !isSame(field)));
      this.refuse(id, { ...this.refused.get(id)?.changes, ...fieldsOf(changes, isSame) }, problem);
      this.show();
      return this.saveWaiting(id);
    }
    this.unanswered.delete(id);
    this.keepWaiting(id, fieldsOf(now, field => !isSame(field)));
    return this.saveWaiting(this.take(id, changes, answer.item));
  }
}
