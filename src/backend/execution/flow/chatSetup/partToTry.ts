import type { Flow } from '@/shared/types/flow';
import { stepAlone } from '@/utils/shared/stepAlone';
import type { ChosenForChat } from './types';

/** The agent as this chat wants it: whole, or only one step of it. `undefined` when that step is gone. */
export const partToTry = (agent: Flow, { startAt, alone }: Pick<ChosenForChat, 'startAt' | 'alone'> = {}): Flow | undefined =>
  alone && startAt ? stepAlone(agent, startAt) : agent;
