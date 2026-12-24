import type { Translator } from '@/frontend/i18n/core';
import type { Model } from '@/shared/types/model';
import { getProviderProfile, type ProviderProfile } from '@/shared/types/model/provider';
import { A2A_MODEL_PROVIDER, isA2AModel } from '@/shared/a2aModels';
import { FLEET_MODEL_PROVIDER, isFleetModel } from '@/shared/fleetModels';

/** A provider profile's name as people read it. Vendor names stay as they are; FLUJO's own kinds are translated. */
export function profileLabel(profile: Pick<ProviderProfile, 'provider' | 'label'>, t: Translator): string {
  if (profile.provider === A2A_MODEL_PROVIDER) return t('models.outside.provider');
  return profile.provider === FLEET_MODEL_PROVIDER ? t('models.fleet.provider') : profile.label;
}

/** The provider a model is shown with: a model of another machine is a Fleet model, whatever it was saved as. */
export function modelProviderLabel(model: Pick<Model, 'provider' | 'adapter' | 'id' | 'baseUrl'>, t: Translator): string {
  if (isA2AModel(model)) return t('models.outside.provider');
  return isFleetModel(model) ? t('models.fleet.provider') : getProviderProfile(model.provider, model.adapter).label;
}
