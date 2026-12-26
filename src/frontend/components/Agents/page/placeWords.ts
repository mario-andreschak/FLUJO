import { fieldName } from '@/frontend/components/MachineChanges/changeWords';
import type { Flow } from '@/shared/types/flow';
import type { FlowPlace } from '@/shared/utils/flowPlaces';
import { stepName, type NamedApps, type Words } from '../steps/stepWords';

/** "Instructions and AI model in “Look”". */
export function valuesInStep(step: string, values: readonly string[], { t, formatList }: Words): string {
  const names = [...new Set(values.map(value => fieldName(value, t)))];
  return t('agentEdit.versions.in', { values: formatList(names), step });
}

/** A place in an agent the way its page calls it. */
export function placeName(agent: Flow, [first, id, , ...value]: FlowPlace, words: Words, apps: NamedApps | undefined): string {
  if (first !== 'nodes') return fieldName(first, words.t);
  const node = agent.nodes.find(step => step.id === id);
  const step = node ? stepName(node, words.t, apps) : '';
  return value.length > 0 ? valuesInStep(step, [value.join('.')], words) : step || fieldName('step', words.t);
}
