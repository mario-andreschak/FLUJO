import { getCurrentWorkspace } from '@/utils/workspace';

type MayTryAgain = (executionId: string, conversationId: string) => boolean;

declare global {
  var __flujoRunsThatMayTryAgain: Map<string, MayTryAgain> | undefined;
}

const everyWorkspace = () => (globalThis.__flujoRunsThatMayTryAgain ??= new Map());

/** The scheduler of this workspace answers from now on. Without one, every run may. */
export const answerWhoMayTryAgain = (answer: MayTryAgain): void => { everyWorkspace().set(getCurrentWorkspace(), answer); };

/** Nobody waits any more for a run whose automation was switched off, paused or deleted, except the person who started it by hand. */
export const mayTryAgain: MayTryAgain = (executionId, conversationId) => everyWorkspace().get(getCurrentWorkspace())?.(executionId, conversationId) ?? true;
