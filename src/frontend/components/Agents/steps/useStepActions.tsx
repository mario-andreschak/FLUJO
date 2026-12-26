'use client';

import type { MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import type { FlowNode } from '@/shared/types/flow';
import { mergeFlows } from '@/shared/utils/mergeFlows';
import { useAgentEditor } from './editor';
import { canBeAgent, stepAsAgent } from './stepAsAgent';
import { copyStep, moveStep, neighbourOf, removeSteps } from './stepEdits';
import { stepName } from './stepWords';

const canBeTried = ({ data }: FlowNode) => data.type !== 'start' && data.type !== 'finish' && data.type !== 'signal';

/** What can be done with a step besides changing it. Undo brings everything back. */
export function useStepActions(): (step: FlowNode) => MoreMenuItem[] {
  const { t } = useI18n();
  const { agent, apps, change, changeWithUndo, tellFailure, open, tryStep } = useAgentEditor();

  const makeAgent = async (step: FlowNode) => {
    const name = stepName(step, t, apps);
    const { made, asker } = stepAsAgent(agent, step.id, name);
    const saved = await flowService.addFlow(made);
    if (saved.success) changeWithUndo(current => mergeFlows(agent, asker, current).flow, name, t('agentEdit.makeAgent.done'));
    else tellFailure(t('agentEdit.makeAgent.failed'), saved.error ?? '');
  };

  return step => [
    ...(tryStep && canBeTried(step) ? [
      { key: 'try', label: t('agentBuild.try.from'), onSelect: () => tryStep(step.id, false) },
      { key: 'tryAlone', label: t('agentBuild.try.alone'), onSelect: () => tryStep(step.id, true) },
    ] : []),
    ...(neighbourOf(agent, step.id, -1) ? [{ key: 'up', label: t('flows.human.moveUp'), onSelect: () => change(current => moveStep(current, step.id, -1)) }] : []),
    ...(neighbourOf(agent, step.id, 1) ? [{ key: 'down', label: t('flows.human.moveDown'), onSelect: () => change(current => moveStep(current, step.id, 1)) }] : []),
    { key: 'copy', label: t('agentEdit.duplicate'), onSelect: () => {
      const { agent: next, copy } = copyStep(agent, step.id);
      change(() => next);
      open(copy?.id);
    } },
    ...(canBeAgent(agent, step.id) ? [{ key: 'agent', label: t('agentEdit.makeAgent'), onSelect: () => void makeAgent(step) }] : []),
    { key: 'remove', label: t('agentEdit.remove'), onSelect: () => changeWithUndo(current => removeSteps(current, [step.id]), stepName(step, t, apps), t('agentEdit.removed')) },
  ];
}
