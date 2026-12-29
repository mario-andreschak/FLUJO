import { useReading } from '@/frontend/hooks/useReading';
import { modelService } from '@/frontend/services/model';
import type { Model } from '@/shared/types/model';

async function readModels(): Promise<Model[]> {
  const models = await modelService.tryLoadModels();
  if (!models) throw new Error('The AI models could not be read');
  return models;
}

/** The AI models to choose from, read when a person first needs them. */
export const useModelChoices = (isNeeded: boolean) => useReading(isNeeded ? 'models' : null, readModels, ['models']);
