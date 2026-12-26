import type { NodeType } from './flow';

/** The kinds of steps an agent can be given, by a person in the editor and by the AI that builds agents. */
export const STEP_KINDS = ['process', 'human', 'subflow', 'static', 'signal'] as const satisfies readonly NodeType[];
export type StepKind = typeof STEP_KINDS[number];
