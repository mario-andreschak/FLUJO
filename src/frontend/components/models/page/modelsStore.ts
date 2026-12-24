import type { ModelService } from '@/frontend/services/model';
import { changedModel, movedBefore, type ModelChanges } from '@/shared/types/model/changes';
import type { Model } from '@/shared/types/model';

export interface SaveProblem {
  /** What FLUJO said, in its words. */
  message: string;
  /** The changes FLUJO refused. Without it the save goes on by itself as soon as FLUJO answers again. */
  refused: boolean;
  fields: string[];
}

export interface ModelsView {
  /** With everything the person changed, saved already or not. */
  models: readonly Model[];
  isLoaded: boolean;
  loadFailed: boolean;
  problems: Readonly<Record<string, SaveProblem>>;
}

type Service = Pick<ModelService, 'tryLoadModels' | 'changeModel'>;

const withChanges = (models: readonly Model[], id: string, changes: ModelChanges): Model[] => {
  const changed = models.map(model => model.id === id ? changedModel(model, changes) : model);
  return changes.before === undefined ? changed : movedBefore(changed, id, changes.before);
};

/** The AI models and what the person changed. Changes show at once, are saved one after the other, and are never lost. */
export class ModelsStore {
  private saved: Model[] = [];
  private readonly waiting = new Map<string, ModelChanges>();
  private readonly sending = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private view: ModelsView = { models: [], isLoaded: false, loadFailed: false, problems: {} };

  constructor(private readonly service: Service) {}

  getView = (): ModelsView => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private show(next: Partial<ModelsView> = {}): void {
    const models = [...this.waiting].reduce((shown, [id, changes]) => withChanges(shown, id, changes), this.saved);
    this.view = { ...this.view, ...next, models };
    this.listeners.forEach(listener => listener());
  }

  load = async (): Promise<void> => {
    const loaded = await this.service.tryLoadModels();
    if (loaded) this.saved = loaded;
    this.show(loaded ? { isLoaded: true, loadFailed: false } : { loadFailed: true });
  };

  /** Shows the changes now. `flush` saves them. */
  change = (id: string, changes: ModelChanges): void => {
    this.waiting.set(id, { ...this.waiting.get(id), ...changes });
    const { [id]: _solved, ...problems } = this.view.problems;
    this.show({ problems });
  };

  /** Takes back changes that were not saved. */
  drop = (id: string): void => {
    this.waiting.delete(id);
    const { [id]: _gone, ...problems } = this.view.problems;
    this.show({ problems });
  };

  flush = async (): Promise<void> => {
    await Promise.all([...this.waiting.keys()].filter(id => !this.view.problems[id]?.refused).map(this.send));
  };

  private send = (id: string): Promise<void> => {
    const running = this.sending.get(id) ?? this.save(id).finally(() => this.sending.delete(id));
    this.sending.set(id, running);
    return running;
  };

  private async save(id: string): Promise<void> {
    const changes = this.waiting.get(id);
    if (!changes) return;
    const answer = await this.service.changeModel(id, changes);
    if (!answer.success) {
      const problem = { message: answer.error ?? '', refused: answer.refused === true, fields: Object.keys(changes) };
      if (this.waiting.has(id)) this.show({ problems: { ...this.view.problems, [id]: problem } });
      return;
    }
    const model = answer.model;
    if (model) this.saved = withChanges(this.saved.map(item => item.id === id ? model : item), id, { before: changes.before });
    const later = Object.fromEntries(Object.entries(this.waiting.get(id) ?? {})
      .filter(([field, value]) => value !== changes[field as keyof ModelChanges]));
    if (Object.keys(later).length) this.waiting.set(id, later);
    else this.waiting.delete(id);
    const { [id]: _solved, ...problems } = this.view.problems;
    this.show({ problems });
    if (Object.keys(later).length) await this.save(id);
  }
}
