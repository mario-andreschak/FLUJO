import { isDeepStrictEqual } from 'node:util';
import type { Persona } from '@/shared/types/enduringAgent';
import { noteItemSave } from '@/backend/services/fleet/machineChanges';

const PERSONA_SETTINGS = [
  'name', 'roleVersionId', 'mission', 'presentation', 'autonomyLevel', 'interruptionPolicy', 'lifecycleState', 'composition',
] as const satisfies readonly (keyof Persona)[];

export type PersonaSettings = Pick<Persona, typeof PERSONA_SETTINGS[number]>;

/** What a person sets on a Persona, without what the Persona keeps up itself (memory, dates, provisioning). */
export function personaSettings(persona: Persona): PersonaSettings {
  return Object.fromEntries(PERSONA_SETTINGS.map(key => [key, persona[key]])) as PersonaSettings;
}

/** Notes who changed a Persona's settings (#1926). A save that only touches its memory changes nothing here. */
export async function notePersonaSave(before: Persona, after: Persona): Promise<void> {
  const [settingsBefore, settingsAfter] = [personaSettings(before), personaSettings(after)];
  if (isDeepStrictEqual(settingsBefore, settingsAfter)) return;
  await noteItemSave('persona', { itemId: after.id, name: after.name, before: settingsBefore, after: settingsAfter });
}
