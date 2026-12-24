import { createAsking } from '@/frontend/chat/store/asking';
import type { ModelService } from '@/frontend/services/model';
import { changedModel, movedBefore, type ModelChanges } from '@/shared/types/model/changes';
import type { Model } from '@/shared/types/model';

export interface SaveProblem {
  /** What FLUJO said, in its words. */
  message: string;
  /** FLUJO refused this change. Without it the save goes on by itself until FLUJO answers again. */
  refused: boolean;
}

export interface ModelsView {
  /** With everything the person changed, saved already or not. */
  models: readonly Model[];
  isLoaded: boolean;
  loadFailed: boolean;
  problems: Readonly<Record<string, SaveProblem>>;
  /** Somebody deleted this one elsewhere while it was changed here. */
  gone?: Model;
}

type Service = Pick<ModelService, 'tryLoadModels' | 'changeModel'>;

const withChanges = (models: readonly Model[], id: string, changes: ModelChanges): Model[] => {
  const changed = models.map(model => model.id === id ? changedModel(model, changes) : model);
  return changes.before === undefined ? changed : movedBefore(changed, id, changes.before);
};

const without = <Value>(all: Readonly<Record<string, Value>>, id: string): Record<string, Value> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));

/** The changes that are not among `done`, or changed again since. */
const notIn = (changes: ModelChanges = {}, done: ModelChanges): ModelChanges => Object.fromEntries(
  Object.entries(changes).filter(([field, value]) => value !== done[field as keyof ModelChanges]),
);

/**
 * The AI models and what the person changed. Changes show at once and are saved one after the other. While FLUJO is away
 * they wait and go on by themselves, also when the page is left.
 */
export class ModelsStore {
  private saved: Model[] = [];
  private saves = 0;
  private readonly waiting = new Map<string, ModelChanges>();
  /** They stay as typed and do not hold back the changes made after them. */
  private readonly refused = new Map<string, ModelChanges>();
  private readonly sending = new Map<string, Promise<void>>();
  private readonly asking = createAsking();
  private isTryingAgain = false;
  private readonly listeners = new Set<() => void>();
  private view: ModelsView = { models: [], isLoaded: false, loadFailed: false, problems: {} };

  constructor(private readonly service: Service) {}

  getView = (): ModelsView => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private show(next: Partial<ModelsView> = {}): void {
    const models = [...this.refused, ...this.waiting].reduce((shown, [id, changes]) => withChanges(shown, id, changes), this.saved);
    this.view = { ...this.view, ...next, models };
    this.listeners.forEach(listener => listener());
  }

  load = async (): Promise<boolean> => {
    let loaded: Model[] | null;
    let savesBefore: number;
    do {
      savesBefore = this.saves;
      loaded = await this.service.tryLoadModels();
    } while (savesBefore !== this.saves);
    if (loaded) this.saved = loaded;
    this.show(loaded ? { isLoaded: true, loadFailed: false } : { loadFailed: true });
    return loaded !== null;
  };

  /** Shows the changes now. `flush` saves them. */
  change = (id: string, changes: ModelChanges): void => {
    this.waiting.set(id, { ...this.waiting.get(id), ...changes });
    const stillRefused = Object.fromEntries(Object.entries(this.refused.get(id) ?? {}).filter(([field]) => !(field in changes)));
    if (Object.keys(stillRefused).length) this.refused.set(id, stillRefused);
    else this.refused.delete(id);
    this.show(this.refused.has(id) ? {} : { problems: without(this.view.problems, id) });
  };

  /** Fields that only work together: they show once they are saved. Resolves to what went wrong, or to nothing. */
  saveTogether = async (id: string, changes: ModelChanges): Promise<string | undefined> => {
    const answer = await this.service.changeModel(id, changes);
    if (answer.isGone) await this.leave(id);
    else if (!answer.success) return answer.error ?? '';
    else this.take(id, answer.model);
    return undefined;
  };

  forgetGone = (): void => this.show({ gone: undefined });

  /** Tries once to save what waits. What does not get through is tried again by itself. */
  flush = async (): Promise<void> => {
    await Promise.all([...this.waiting.keys()].map(this.send));
    if (this.waiting.size) void this.tryAgain();
  };

  private async tryAgain(): Promise<void> {
    if (this.isTryingAgain) return;
    this.isTryingAgain = true;
    for (let attempt = 0; this.waiting.size; attempt += 1) {
      await this.asking.pause(attempt);
      await Promise.all([...this.waiting.keys()].map(this.send));
    }
    this.isTryingAgain = false;
  }

  private take(id: string, model: Model | undefined): void {
    this.saves += 1;
    if (model) this.saved = this.saved.map(item => item.id === id ? model : item);
    this.show();
  }

  private async leave(id: string): Promise<void> {
    const gone = this.saved.find(model => model.id === id);
    this.waiting.delete(id);
    this.refused.delete(id);
    this.saved = this.saved.filter(model => model.id !== id);
    this.show({ gone, problems: without(this.view.problems, id) });
    await this.load();
  }

  private send = (id: string): Promise<void> => {
    const running = this.sending.get(id) ?? this.save(id).finally(() => this.sending.delete(id));
    this.sending.set(id, running);
    return running;
  };

  private settle(id: string, sent: ModelChanges): void {
    const later = notIn(this.waiting.get(id), sent);
    if (Object.keys(later).length) this.waiting.set(id, later);
    else this.waiting.delete(id);
  }

  private async save(id: string): Promise<void> {
    const changes = this.waiting.get(id);
    if (!changes) return;
    const answer = await this.service.changeModel(id, changes);
    if (answer.isGone) return this.leave(id);
    if (!answer.success) {
      const problem = { message: answer.error ?? '', refused: answer.refused === true };
      if (problem.refused) {
        const unchangedSince = Object.fromEntries(Object.entries(changes)
          .filter(([field, value]) => this.waiting.get(id)?.[field as keyof ModelChanges] === value));
        this.settle(id, changes);
        if (Object.keys(unchangedSince).length) this.refused.set(id, { ...this.refused.get(id), ...unchangedSince });
      }
      this.show({ problems: { ...this.view.problems, [id]: problem } });
      if (!problem.refused) return;
    } else {
      this.settle(id, changes);
      if (changes.before !== undefined) this.saved = movedBefore(this.saved, id, changes.before);
      this.take(id, answer.model);
      if (!this.refused.has(id)) this.show({ problems: without(this.view.problems, id) });
    }
    if (this.waiting.has(id)) await this.save(id);
  }
}
