import type { Flow } from '@/shared/types/flow';
import { isWritten, placesThatDiffer, valueAt, withValueAt, type FlowPlace } from '@/shared/utils/flowPlaces';
import { isSame, mergeFlows } from '@/shared/utils/mergeFlows';

const TYPING_PAUSE_MS = 600;
const RETRY_MS = 5_000;
/** Letters typed one after the other are one change to undo. */
const SAME_CHANGE_MS = 1_500;

interface Change {
  before: Flow;
  after: Flow;
  group?: string;
  at: number;
}

/** Not remembered as written: a step somebody deleted stays when another still works on it. */
const isWholeStep = (place: FlowPlace) => place[0] === 'nodes' && place.length === 2;

/** What this person wrote at one place, as it was saved. */
export interface Written {
  place: FlowPlace;
  value: unknown;
  /** The state of the agent it was saved with. */
  savedWith: number;
}

export interface AgentState {
  agent: Flow;
  /** Where others have put something else instead of what this person wrote. */
  putAside: Written[];
  saving: 'saved' | 'saving' | 'not-saved';
  /** The server does not take the agent as it is, so trying again as it is does not help. */
  refused?: Error;
  /** Somebody deleted the agent. */
  isGone: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export class AgentRefused extends Error {
  constructor(readonly reason: Error) { super(reason.message); }
}
export class AgentGone extends Error {}

/** With `keepsVersion`, what the server has now stays as a version. */
export type SaveEdit = (base: Flow, mine: Flow, keepsVersion: boolean) => Promise<Flow>;

/** One agent while a person works on it. What they change is shown at once and saves itself. */
export class AgentDocument {
  private state: AgentState;
  private stored: Flow;
  private undoable: Change[] = [];
  private redoable: Change[] = [];
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private underWay: Promise<void> | undefined;
  private keepsVersion = false;
  private written = new Map<string, Written>();
  /** What others saved is known here, but this page still has something else at the same place. */
  private isAhead = false;

  /** `mayChange`: whether the person may change it at this moment. What they changed before is still saved. */
  constructor(agent: Flow, private readonly save: SaveEdit, private readonly mayChange: () => boolean) {
    this.stored = agent;
    this.state = { agent, putAside: [], saving: 'saved', isGone: false, canUndo: false, canRedo: false };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getState = () => this.state;

  /** Changes with the same `group` that follow each other are undone together. Gives back what undoes just this change. */
  change = (edit: (agent: Flow) => Flow, group?: string): (() => void) | undefined => {
    if (!this.mayChange()) return undefined;
    const before = this.state.agent;
    const after = edit(before);
    if (isSame(before, after)) return undefined;
    const last = this.undoable.at(-1);
    const at = Date.now();
    const isMore = last && group !== undefined && last.group === group && at - last.at < SAME_CHANGE_MS;
    const change = isMore ? Object.assign(last, { after, at }) : { before, after, group, at };
    if (!isMore) this.undoable.push(change);
    this.redoable = [];
    this.show(after);
    return () => this.takeBack(change);
  };

  /** The same for what somebody may want back another day, such as a text an AI wrote anew. What is there now is saved before. */
  replace = (edit: (agent: Flow) => Flow): (() => void) | undefined => {
    void this.flush();
    const undo = this.change(edit);
    if (undo) this.keepsVersion = true;
    return undo;
  };

  /** When what `undo` takes back was done. */
  changedAt = () => this.undoable.at(-1)?.at;

  undo = () => this.takeBack(this.undoable.at(-1));

  redo = () => {
    if (!this.mayChange()) return;
    const change = this.redoable.pop();
    if (!change) return;
    this.undoable.push({ ...change, group: undefined, at: Date.now() });
    this.show(mergeFlows(change.before, change.after, this.state.agent).flow);
  };

  /** Saves now instead of after a pause. Settles when everything is saved or a try has failed. */
  flush = async (): Promise<void> => {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.underWay) {
      await this.underWay;
      if (this.state.saving === 'saving') await this.flush();
      return;
    }
    const base = this.stored;
    const mine = this.state.agent;
    if (isSame(base, mine) && !this.isAhead) {
      this.update({ saving: 'saved', refused: undefined });
      return;
    }
    this.underWay = this.send(base, mine).finally(() => { this.underWay = undefined; });
    await this.underWay;
  };

  /** Takes in what others saved meanwhile. */
  learn = (theirs: Flow) => {
    if (this.underWay) {
      void this.underWay.then(() => this.learn(theirs));
      return;
    }
    if ((theirs.updatedAt ?? 0) < (this.stored.updatedAt ?? 0)) return;
    this.update({ ...this.joined(this.stored, theirs), isGone: false });
  };

  wasDeleted = () => this.update({ isGone: true });

  private takeBack(change: Change | undefined) {
    if (!change || !this.mayChange() || !this.undoable.includes(change)) return;
    this.undoable = this.undoable.filter(other => other !== change);
    this.redoable.push(change);
    this.show(mergeFlows(change.after, change.before, this.state.agent).flow);
  }

  /**
   * What is on the page, changed since `base`, together with what the server has now. Where both changed the same, the
   * page keeps its own and still remembers the value from before, so that the next save says so to the server.
   */
  private joined(base: Flow, saved: Flow): Pick<AgentState, 'agent' | 'putAside'> {
    const { agent } = this.state;
    const { flow, replaced } = mergeFlows(base, agent, saved);
    this.stored = replaced.reduce((known, place) => withValueAt(known, place, valueAt(base, place)), saved);
    this.isAhead = replaced.length > 0;
    if (isSame(flow, agent)) return { agent, putAside: this.state.putAside };
    const putAside = [...this.written.values()].filter(({ place, value }) => {
      const now = valueAt(flow, place);
      return !isSame(now, value) && !isSame(now, valueAt(agent, place));
    });
    return { agent: flow, putAside };
  }

  private async send(base: Flow, mine: Flow) {
    const { keepsVersion } = this;
    this.keepsVersion = false;
    this.update({ saving: 'saving' });
    try {
      const saved = await this.save(base, mine, keepsVersion);
      for (const place of placesThatDiffer(base, mine).filter(place => isWritten(place) && !isWholeStep(place))) {
        this.written.set(JSON.stringify(place), { place, value: valueAt(saved, place), savedWith: saved.updatedAt ?? 0 });
      }
      const joined = this.joined(mine, saved);
      const isDone = isSame(saved, joined.agent);
      this.update({ ...joined, saving: isDone ? 'saved' : 'saving', refused: undefined, isGone: false });
      if (!isDone) this.saveIn(TYPING_PAUSE_MS);
    } catch (error) {
      this.keepsVersion ||= keepsVersion;
      const changedMeanwhile = this.state.agent !== mine;
      this.update({
        saving: 'not-saved',
        refused: error instanceof AgentRefused ? error.reason : undefined,
        isGone: error instanceof AgentGone,
      });
      if (changedMeanwhile) this.saveIn(TYPING_PAUSE_MS);
      else if (!(error instanceof AgentRefused) && !(error instanceof AgentGone)) this.saveIn(RETRY_MS);
    }
  }

  private show(agent: Flow) {
    this.update({ agent, saving: 'saving' });
    this.saveIn(TYPING_PAUSE_MS);
  }

  private saveIn(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), ms);
  }

  private update(changes: Partial<AgentState>) {
    this.state = { ...this.state, ...changes, canUndo: this.undoable.length > 0, canRedo: this.redoable.length > 0 };
    for (const listener of this.listeners) listener();
  }
}
