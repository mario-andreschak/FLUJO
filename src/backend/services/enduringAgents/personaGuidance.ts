import { modelService } from '@/backend/services/model';
import { resolveModelGuidance } from '@/shared/types/model/guidance';
import { getBehaviorRevision, listBehaviorBindings } from './store';

/**
 * True when every AI step in every Behavior of the Persona runs on a model
 * that gets Light guidance (#1701). A goal round's message is written before
 * FLUJO knows which Behavior and model will answer it, so Light needs all of
 * them; a Persona without AI steps keeps Full.
 */
export async function personaGuidanceIsLight(personaId: string): Promise<boolean> {
  const bindings = await listBehaviorBindings(personaId);
  const revisions = await Promise.all(bindings.map((binding) => getBehaviorRevision(binding.activeRevisionId)));
  const modelIds = revisions.flatMap((revision) => (revision?.flowSnapshot.nodes ?? [])
    .filter((node) => node.type === 'process')
    .map((node) => node.data.properties?.boundModel));
  if (modelIds.length === 0 || revisions.some((revision) => !revision)) return false;
  const models = await modelService.loadModels();
  return modelIds.every((id) => {
    const model = typeof id === 'string' ? models.find((candidate) => candidate.id === id) : undefined;
    return model !== undefined && resolveModelGuidance(model, models).level === 'light';
  });
}
