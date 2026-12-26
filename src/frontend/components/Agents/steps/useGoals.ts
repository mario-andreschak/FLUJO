'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useAgentEditor } from './editor';
import { newStepOf } from './stepEdits';
import { stepName } from './stepWords';
import { waysFrom } from './stepTree';
import { goalsFrom, type Goal } from './wayEdits';

export interface NamedGoal {
  /** The step it leads to, or `end`. */
  key: string;
  label: string;
  goal: Goal;
}

/**
 * Everywhere a way out of this step can lead to, in words: back to a step, on with one, or to the end. Each answer of a
 * person can lead anywhere. From any other step one way leads to each place, so what the others lead to is left out.
 */
export function useGoals(step: FlowNode, except?: string): NamedGoal[] {
  const { t } = useI18n();
  const { agent, apps } = useAgentEditor();
  const taken = step.data.type === 'human' ? [] : waysFrom(agent, step.id).filter(({ edge }) => edge.id !== except).map(({ to }) => to);
  const end = agent.nodes.find(({ data }) => data.type === 'finish');
  return [
    ...goalsFrom(agent, step.id).filter(({ step: { id } }) => !taken.includes(id)).map(({ step: to, isBack }) => ({
      key: to.id, label: t(isBack ? 'agentBuild.goal.back' : 'agentBuild.goal.on', { name: stepName(to, t, apps) }), goal: { step: to.id },
    })),
    ...(end && taken.includes(end.id) ? [] : [{ key: 'end', label: t('agentBuild.goal.end'), goal: 'end' as const }]),
  ];
}

/** Makes a step. An AI step gets the AI the last one has. */
export function useNewStep(): (type: Parameters<typeof newStepOf>[0]) => FlowNode {
  const { agent, models } = useAgentEditor();
  return type => newStepOf(type, agent, models);
}
