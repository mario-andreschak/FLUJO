import type { Flow } from '@/shared/types/flow';
import { ownStepName } from './stepNames';

const WORKING_STEPS = new Set(['process', 'subflow']);

/** The steps of an agent that do its work. The name is empty when nobody named the step. */
export const stepsOfAgent = (agent: Flow | undefined) => (agent?.nodes ?? [])
  .map(({ id, type, data }) => ({ id, name: ownStepName(data.label), kind: type ?? data.type }))
  .filter(({ kind }) => WORKING_STEPS.has(kind));
