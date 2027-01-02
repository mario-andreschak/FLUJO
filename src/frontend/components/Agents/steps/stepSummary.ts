import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import type { StepText } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/mapEditing';
import type { Translator } from '@/frontend/i18n/core';
import type { FlowNode } from '@/shared/types/flow';
import { humanStepIssues, type HumanStepProperties } from '@/utils/shared/humanStep';
import type { AgentEditor } from './editor';
import { isUnfinished, type FixedEntry } from './forms/fixedEntries';
import { appsOf, helpersOf } from './stepEdits';
import { hasItsHelpers } from './stepValues';
import { aboutStep, hasOwnName, kindName, stepName, type Words } from './stepWords';

type Known = Pick<AgentEditor, 'agent' | 'models' | 'apps' | 'agents' | 'justAdded'>;

/** One line that says what a step does. */
export function stepSummary(step: FlowNode, { agent, models, apps, agents }: Known, words: Words): string {
  const { properties = {}, type } = step.data;
  const { t } = words;
  if (type === 'process') {
    const model = models?.find(({ id }) => id === properties.boundModel);
    const names = [
      ...appsOf(agent, step.id).map(node => stepName(node, t, apps)),
      ...helpersOf(agent, step.id).map(node => agents?.find(({ id }) => id === node.data.properties?.subflowId)?.name ?? stepName(node, t, apps)),
    ];
    return [model ? nameOfModel(model) : hasOwnName(step) ? kindName(type, t) : '', ...names].filter(Boolean).join(' · ');
  }
  return aboutStep(step.data, new Map(agents?.map(({ id, name }) => [id, name])), words);
}

/** What the map says about a step. */
export function stepText(step: FlowNode, known: Known, words: Words): StepText {
  return { name: stepName(step, words.t, known.apps), about: stepSummary(step, known, words), problem: stepProblem(step, known, words.t) };
}

/** What a person must still do so that the step works. */
export function stepProblem(step: FlowNode, { agent, models, apps, agents, justAdded }: Known, t: Translator): string | undefined {
  if (step.id === justAdded) return undefined;
  const { properties = {}, type } = step.data;
  if (type === 'process') {
    if (models && !models.some(({ id }) => id === properties.boundModel) && (!properties.boundModel || !models.length)) return t('agentEdit.model.needed');
    const missing = apps && appsOf(agent, step.id).find(node => !apps.some(({ name }) => name === node.data.properties?.boundServer));
    if (missing) return t('agentEdit.apps.missingOne', { name: stepName(missing, t, apps) });
  }
  if (type === 'human' && humanStepIssues(properties as HumanStepProperties).length) return t('agentEdit.person.unfinished');
  if (type === 'subflow' && agents && !hasItsHelpers(step, agents)) return t('agentEdit.helper.choose');
  if (type === 'signal' && !properties.topic) return t('agentEdit.signal.name.needed');
  if (type === 'static' && Array.isArray(properties.entries) && (properties.entries as FixedEntry[]).some(isUnfinished)) return t('agentEdit.fixed.unfinished');
  return undefined;
}
