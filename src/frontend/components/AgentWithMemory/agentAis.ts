import { aisOfSteps, changeAis, type ChangedAgent } from '@/frontend/components/Agents/steps/changeAis';
import { personasService } from '@/frontend/services/personas';
import type { PersonaComposition } from '@/shared/types/enduringAgent';
import type { Model } from '@/shared/types/model';

const partsOf = ({ core, behaviorCards }: PersonaComposition) => [
  ...(core ? [{ card: core, target: { target: 'core' as const } }] : []),
  ...behaviorCards.map(card => ({ card, target: { target: 'behavior' as const, behaviorRef: card.ref } })),
];

/** The AIs of an agent with memory, the one of its own steps first, and how many steps each does. */
export function aisOfAgent(composition: PersonaComposition, models: readonly Model[]): Map<string, number> {
  const ais = new Map<string, number>();
  for (const { card } of partsOf(composition)) {
    for (const id of card.flow ? aisOfSteps(card.flow, models) : []) ais.set(id, (ais.get(id) ?? 0) + 1);
  }
  return ais;
}

/** All steps with this AI get another one. What the agent shares with others becomes its own first, so theirs stays as it is. */
export async function changeAiOfAgent(personaId: string, from: string, to: Model, models: readonly Model[]): Promise<ChangedAgent[]> {
  const usesIt = ({ card }: ReturnType<typeof partsOf>[number]) => card.flow !== undefined && (
    from !== to.id
      ? aisOfSteps(card.flow, models).includes(from)
      : card.flow.nodes.some(node => node.data.type === 'process' && node.data.properties?.boundModel !== to.id
        && aisOfSteps({ nodes: [node], allowedModels: card.flow!.allowedModels }, models)[0] === from)
  );
  let composition = await personasService.getComposition(personaId);
  for (const { card, target } of partsOf(composition).filter(part => part.card.binding.mode === 'shared' && usesIt(part))) {
    ({ composition } = await personasService.copyCompositionFlow(personaId, {
      expectedUpdatedAt: composition.expectedUpdatedAt, sourceFlowRef: card.effectiveFlowRef, ...target,
    }));
  }
  const changed: ChangedAgent[] = [];
  await changeAis(partsOf(composition).filter(usesIt).map(({ card }) => card.effectiveFlowRef), models, new Map([[from, to]]), one => changed.push(one));
  return changed;
}
