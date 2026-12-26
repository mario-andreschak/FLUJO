import { meantBy } from '@/shared/apiNames';
import type { Flow } from './flow';

/** What follows `flow-` when a program asks for this agent. */
export const flowApiName = (flow: Pick<Flow, 'name' | 'apiName'>): string => flow.apiName ?? flow.name;

/** The agents someone can mean by an id, a name, or `flow-` and the name for programs. */
export function flowsMeantBy<T extends Pick<Flow, 'id' | 'name' | 'apiName'>>(ref: string, flows: readonly T[]): T[] {
  const meant = meantBy(ref, flows, flow => flow.name);
  return meant.length || !ref.startsWith('flow-') ? meant : meantBy(ref.slice('flow-'.length), flows, flow => flow.name);
}
