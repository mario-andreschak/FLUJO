import type { Translator } from '@/frontend/i18n/core';
import type { ProviderProfile } from '@/shared/types/model/provider';
import { A2A_MODEL_PROVIDER } from '@/shared/a2aModels';
import { FLEET_MODEL_PROVIDER } from '@/shared/fleetModels';

/** A provider profile's name as people read it. Vendor names stay as they are; FLUJO's own kinds are translated. */
export function profileLabel(profile: Pick<ProviderProfile, 'provider' | 'label'>, t: Translator): string {
  if (profile.provider === A2A_MODEL_PROVIDER) return t('models.outside.provider');
  return profile.provider === FLEET_MODEL_PROVIDER ? t('models.fleet.provider') : profile.label;
}
