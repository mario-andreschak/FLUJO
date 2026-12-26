import type { ModelService } from '@/frontend/services/model';
import { ChangesStore, type SaveAnswer } from '@/frontend/utils/changesStore';
import { reasonOf } from '@/frontend/utils/request';
import { changedModel, movedBefore, type ModelChanges } from '@/shared/types/model/changes';
import type { Model } from '@/shared/types/model';

type Service = Pick<ModelService, 'readModels' | 'changeModel'>;

const inPlace = (models: Model[], id: string, { before }: ModelChanges): Model[] =>
  before === undefined ? models : movedBefore(models, id, before);

/** The AI models in their order, and what the person changed. What was refused stays as typed. */
export class ModelsStore extends ChangesStore<Model, ModelChanges> {
  constructor(private readonly service: Service) {
    super({});
  }

  protected idOf({ id }: Model): string {
    return id;
  }

  protected read(): Promise<Model[] | { error: string }> {
    return this.service.readModels().catch((error: unknown) => ({ error: reasonOf(error) }));
  }

  protected async save(id: string, changes: ModelChanges): Promise<SaveAnswer<Model>> {
    const answer = await this.service.changeModel(id, changes);
    if (answer.isGone) return { isGone: true };
    return answer.success ? { item: answer.model } : { problem: { message: answer.error ?? '', refused: answer.refused === true } };
  }

  protected withChanges(models: readonly Model[], id: string, changes: ModelChanges): Model[] {
    return inPlace(models.map(model => model.id === id ? changedModel(model, changes) : model), id, changes);
  }

  protected withSaved(models: Model[], id: string, changes: ModelChanges, saved: Model | undefined): Model[] {
    return inPlace(saved ? models.map(model => model.id === id ? saved : model) : models, id, changes);
  }
}
