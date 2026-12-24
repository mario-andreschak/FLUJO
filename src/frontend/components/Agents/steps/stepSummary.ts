import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import type { Translator } from '@/frontend/i18n/core';
import type { FlowNode } from '@/shared/types/flow';
import { humanStepIssues, type HumanStepProperties } from '@/utils/shared/humanStep';
import { appLabel, type AgentEditor } from './editor';
import { isUnfinished, type FixedEntry } from './forms/fixedEntries';
import { appsOf, helpersOf } from './stepEdits';
import { hasOwnName, kindName, stepName } from './stepWords';

/** One line that says what a step does. */
export function stepSummary(step: FlowNode, { agent, models, apps, agents }: AgentEditor, t: Translator): string {
  const { properties = {}, type } = step.data;
  if (type === 'process') {
    const model = models?.find(({ id }) => id === properties.boundModel);
    const names = [
      ...appsOf(agent, step.id).map(node => {
        const app = apps?.find(({ name }) => name === node.data.properties?.boundServer);
        return app ? appLabel(app) : stepName(node, t);
      }),
      ...helpersOf(agent, step.id).map(node => agents?.find(({ id }) => id === node.data.properties?.subflowId)?.name ?? stepName(node, t)),
    ];
    return [model ? nameOfModel(model) : hasOwnName(step) ? kindName(type, t) : '', ...names].filter(Boolean).join(' · ');
  }
  if (type === 'human') return t('agentPage.kind.human.about');
  if (type === 'subflow') return agents?.find(({ id }) => id === properties.subflowId)?.name ?? '';
  return hasOwnName(step) ? kindName(type, t) : '';
}

/** What a person must still do so that the step works. */
export function stepProblem(step: FlowNode, { agent, models, apps, agents }: AgentEditor, t: Translator): string | undefined {
  const { properties = {}, type } = step.data;
  if (type === 'process') {
    if (models && !models.some(({ id }) => id === properties.boundModel) && (!properties.boundModel || !models.length)) return t('agentPage.model.needed');
    const missing = apps && appsOf(agent, step.id).find(node => !apps.some(({ name }) => name === node.data.properties?.boundServer));
    if (missing) return t('agentPage.apps.missingOne', { name: stepName(missing, t) });
  }
  if (type === 'human' && humanStepIssues(properties as HumanStepProperties).length) return t('agentPage.person.unfinished');
  if (type === 'subflow' && agents && !agents.some(({ id }) => id === properties.subflowId)) return t('agentPage.helper.choose');
  if (type === 'signal' && !properties.topic) return t('agentPage.signal.name.needed');
  if (type === 'static' && Array.isArray(properties.entries) && (properties.entries as FixedEntry[]).some(isUnfinished)) return t('agentPage.fixed.unfinished');
  return undefined;
}
