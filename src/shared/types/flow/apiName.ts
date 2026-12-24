import type { Flow } from './flow';

/** What follows `flow-` when a program asks for this agent. */
export const flowApiName = (flow: Pick<Flow, 'name' | 'apiName'>): string => flow.apiName ?? flow.name;
