import { meantBy } from '@/shared/apiNames';
import type { Flow } from './flow';

/** What follows `flow-` when a program asks for this agent. */
export const flowApiName = (flow: Pick<Flow, 'name' | 'apiName'>): string => flow.apiName ?? flow.name;

/** The agents someone can mean by an id or a name. */
export const flowsMeantBy = <T extends Pick<Flow, 'id' | 'name' | 'apiName'>>(ref: string, flows: readonly T[]): T[] =>
  meantBy(ref, flows, flow => flow.name);
