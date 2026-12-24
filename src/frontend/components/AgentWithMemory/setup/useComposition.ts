"use client";

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import type { Flow } from '@/frontend/types/flow/flow';
import type {
  BehaviorBinding,
  PersonaBehaviorComposition,
  PersonaComposition,
  PersonaFlowBinding,
} from '@/shared/types/enduringAgent';
import { useAgentPage, type UndoOffer } from '../AgentContext';
import { abilitiesToSave, changeAbility, putAbilityBack, swapAbilities } from './abilities';

export interface Parts {
  composition: PersonaComposition;
  flows: Flow[];
}

type AbilityList = readonly PersonaBehaviorComposition[];

/** Which agent a choice is for: the steps of the agent itself, one ability, or a new ability. */
export type Target = { kind: 'steps' } | { kind: 'ability'; ref: string; name: string } | { kind: 'new' };

/** What an agent with memory is made of, and what a person changes about it. Every change starts from the newest state. */
export function useComposition() {
  const { t } = useI18n();
  const { id, act, change, detail } = useAgentPage();
  const [parts, setParts] = useState<Parts | null>(null);
  const [failed, setFailed] = useState(false);
  const { updatedAt } = detail.persona;

  const load = useCallback(() => Promise.all([
    personasService.getComposition(id),
    flowService.loadFlows({ refresh: true }),
  ]).then(([composition, flows]) => {
    setParts({ composition, flows });
    setFailed(false);
  }, () => setFailed(true)), [id]);
  useEffect(() => { void load(); }, [load, updatedAt]);

  const changes = useMemo(() => {
    const store = async (apply: (now: PersonaComposition) => Promise<PersonaComposition>) => {
      const composition = await apply(await personasService.getComposition(id));
      setParts((current) => (current ? { ...current, composition } : current));
      return composition;
    };
    const setAbilities = (next: (abilities: AbilityList) => AbilityList) => store((now) => (
      personasService.updateComposition(id, { expectedUpdatedAt: now.expectedUpdatedAt, behaviors: abilitiesToSave(next(now.behaviors)) })
    ));
    const setSteps = (coreBinding: PersonaFlowBinding) => store((now) => (
      personasService.updateComposition(id, { expectedUpdatedAt: now.expectedUpdatedAt, coreBinding })
    ));
    const bind = (target: Target, binding: PersonaFlowBinding) => {
      if (target.kind === 'steps') return setSteps(binding);
      if (target.kind === 'ability') return setAbilities((abilities) => changeAbility(abilities, target.ref, { binding }));
      return store((now) => personasService.addBehavior(id, {
        expectedUpdatedAt: now.expectedUpdatedAt,
        sourceFlowRef: binding.sharedFlowRef!,
        mode: 'shared',
      }));
    };
    const undoFor = (target: Target, before: PersonaComposition | undefined): UndoOffer | undefined => {
      if (target.kind === 'new' || !before) return undefined;
      const card = target.kind === 'steps' ? before.core : before.behaviorCards.find(({ ref }) => ref === target.ref);
      return card ? { message: t('agentPage.setup.changedNote'), run: () => bind(target, card.binding) } : undefined;
    };

    return {
      use: (target: Target, flowId: string, before?: PersonaComposition) => act(
        () => bind(target, { mode: 'shared', sharedFlowRef: flowId }),
        undoFor(target, before),
      ),
      useOwnCopy: (target: Target, flowId: string, before?: PersonaComposition) => act(() => store(async (now) => {
        const { expectedUpdatedAt } = now;
        if (target.kind === 'new') {
          return personasService.addBehavior(id, { expectedUpdatedAt, sourceFlowRef: flowId, mode: 'persona_copy' });
        }
        const { composition } = await personasService.copyCompositionFlow(id, {
          expectedUpdatedAt,
          sourceFlowRef: flowId,
          ...(target.kind === 'steps' ? { target: 'core' } : { target: 'behavior', behaviorRef: target.ref }),
        });
        return composition;
      }), undoFor(target, before)),
      rename: (ref: string, name: string) => change(() => setAbilities((abilities) => changeAbility(abilities, ref, { name }))),
      swap: (ref: string, otherRef: string) => act(() => setAbilities((abilities) => swapAbilities(abilities, ref, otherRef))),
      remove: (ref: string, name: string, before: PersonaComposition) => {
        const index = before.behaviors.findIndex((ability) => ability.ref === ref);
        const ability = before.behaviors[index];
        return act(() => setAbilities((abilities) => abilities.filter((other) => other.ref !== ref)), ability ? {
          message: t('agentPage.removedNote', { name }),
          run: () => setAbilities((abilities) => putAbilityBack(abilities, ability, index)),
        } : undefined);
      },
      useVersion: (binding: BehaviorBinding, revisionId: string) => {
        const activate = (next: string, expected: string) => (
          personasService.activateBehavior(id, binding.id, { revisionId: next, expectedActiveRevisionId: expected })
        );
        return act(() => activate(revisionId, binding.activeRevisionId), {
          message: t('agentPage.setup.changedNote'),
          run: () => activate(binding.activeRevisionId, revisionId),
        });
      },
    };
  }, [act, change, id, t]);

  return { parts, failed, load, ...changes };
}

export type CompositionChanges = Omit<ReturnType<typeof useComposition>, 'parts' | 'failed' | 'load'>;
