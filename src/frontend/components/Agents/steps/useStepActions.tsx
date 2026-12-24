'use client';

import type { MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import type { FlowNode } from '@/shared/types/flow';
import { buildProcessToSubflowDraft } from '@/frontend/components/Flow/FlowManager/FlowBuilder/utils/convertProcessToSubflow';
import { useAgentEditor } from './editor';
import { copyStep, moveStep, neighbourOf, removeSteps } from './stepEdits';
import { stepName } from './stepWords';

/** What can be done with a step besides changing it. Undo brings everything back. */
export function useStepActions(): (step: FlowNode) => MoreMenuItem[] {
  const { t } = useI18n();
  const { agent, change, open } = useAgentEditor();

  const makeAgent = async (step: FlowNode) => {
    const draft = buildProcessToSubflowDraft({ parentFlow: agent, processNodeId: step.id, subflowName: stepName(step, t) });
    if (!draft.valid || !draft.childFlow || !draft.parentFlow) return;
    const { nodes, edges } = draft.parentFlow;
    const { success } = await flowService.saveFlow(draft.childFlow);
    if (success) change(current => ({ ...current, nodes, edges }));
  };
  const canBeAgent = (step: FlowNode) => step.data.type === 'process'
    && buildProcessToSubflowDraft({ parentFlow: agent, processNodeId: step.id, subflowName: stepName(step, t) }).valid;

  return step => [
    ...(neighbourOf(agent, step.id, -1) ? [{ key: 'up', label: t('flows.human.moveUp'), onSelect: () => change(current => moveStep(current, step.id, -1)) }] : []),
    ...(neighbourOf(agent, step.id, 1) ? [{ key: 'down', label: t('flows.human.moveDown'), onSelect: () => change(current => moveStep(current, step.id, 1)) }] : []),
    { key: 'copy', label: t('agentPage.duplicate'), onSelect: () => {
      const { agent: next, copy } = copyStep(agent, step.id);
      change(() => next);
      open(copy?.id);
    } },
    ...(canBeAgent(step) ? [{ key: 'agent', label: t('agentPage.makeAgent'), onSelect: () => void makeAgent(step) }] : []),
    { key: 'remove', label: t('agentPage.remove'), onSelect: () => change(current => removeSteps(current, [step.id])) },
  ];
}
