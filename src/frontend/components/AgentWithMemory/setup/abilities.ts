import type {
  PersonaBehaviorComposition,
  PersonaComposition,
  PersonaFlowBinding,
  UpdatePersonaBehaviorComposition,
} from '@/shared/types/enduringAgent';
import { isAbility } from '@/shared/utils/agentWork';

function bindingOf({ binding, sourceFlowRef, overrideFlowRef }: PersonaBehaviorComposition): PersonaFlowBinding | null {
  if (binding) return binding;
  if (overrideFlowRef) {
    return { mode: 'persona_copy', ...(sourceFlowRef ? { sharedFlowRef: sourceFlowRef } : {}), personaFlowRef: overrideFlowRef };
  }
  return sourceFlowRef ? { mode: 'shared', sharedFlowRef: sourceFlowRef } : null;
}

/** The abilities as the server takes them, in the order they stand here. */
export function abilitiesToSave(abilities: readonly PersonaBehaviorComposition[]): UpdatePersonaBehaviorComposition[] {
  return abilities.flatMap(({ ref, slotKey, name, description, ...rest }) => {
    const binding = bindingOf({ ref, name, ...rest });
    return binding ? [{ ref, ...(slotKey ? { slotKey } : {}), name, ...(description ? { description } : {}), binding }] : [];
  }).map((ability, order) => ({ ...ability, order }));
}

export const changeAbility = (
  abilities: readonly PersonaBehaviorComposition[],
  ref: string,
  part: Partial<Pick<PersonaBehaviorComposition, 'name' | 'binding'>>,
) => abilities.map((ability) => (ability.ref === ref ? { ...ability, ...part } : ability));

export function swapAbilities(abilities: readonly PersonaBehaviorComposition[], ref: string, otherRef: string) {
  const next = [...abilities];
  const from = next.findIndex((ability) => ability.ref === ref);
  const to = next.findIndex((ability) => ability.ref === otherRef);
  if (from >= 0 && to >= 0) [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Puts an ability back where it stood, beside whatever changed in the meantime. */
export function putAbilityBack(abilities: readonly PersonaBehaviorComposition[], ability: PersonaBehaviorComposition, index: number) {
  if (abilities.some(({ ref }) => ref === ability.ref)) return [...abilities];
  return [...abilities.slice(0, index), ability, ...abilities.slice(index)];
}

/** The memory upkeep and everything the agent can call; its own steps stand apart. */
export const shownAbilities = ({ core, behaviorCards }: PersonaComposition) => (
  behaviorCards.filter(({ slotKey }) => isAbility(slotKey, Boolean(core)))
);
