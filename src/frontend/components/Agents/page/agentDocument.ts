import type { Flow } from '@/shared/types/flow';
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

export interface AgentState {
  agent: Flow;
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

  /** `mayChange`: whether the person may change it at this moment. What they changed before is still saved. */
  constructor(agent: Flow, private readonly save: SaveEdit, private readonly mayChange: () => boolean) {
    this.stored = agent;
    this.state = { agent, saving: 'saved', isGone: false, canUndo: false, canRedo: false };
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

  undo = () => this.takeBack(this.undoable.at(-1));

  redo = () => {
    if (!this.mayChange()) return;
    const change = this.redoable.pop();
    if (!change) return;
    this.undoable.push({ ...change, group: undefined });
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
    if (isSame(base, mine)) {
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
    const { flow } = mergeFlows(this.stored, this.state.agent, theirs);
    this.stored = theirs;
    this.update({ agent: isSame(flow, this.state.agent) ? this.state.agent : flow, isGone: false });
  };

  wasDeleted = () => this.update({ isGone: true });

  private takeBack(change: Change | undefined) {
    if (!change || !this.mayChange() || !this.undoable.includes(change)) return;
    this.undoable = this.undoable.filter(other => other !== change);
    this.redoable.push(change);
    this.show(mergeFlows(change.after, change.before, this.state.agent).flow);
  }

  private async send(base: Flow, mine: Flow) {
    const { keepsVersion } = this;
    this.keepsVersion = false;
    this.update({ saving: 'saving' });
    try {
      const saved = await this.save(base, mine, keepsVersion);
      const { flow } = mergeFlows(mine, this.state.agent, saved);
      this.stored = saved;
      const isDone = isSame(saved, flow);
      this.update({ agent: flow, saving: isDone ? 'saved' : 'saving', refused: undefined, isGone: false });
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
