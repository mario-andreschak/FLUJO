import type { ProblemCode } from '@/shared/refusal';

/** An agent whose file is there and could not be read just now. That says nothing about whether it was deleted. */
export class AgentNotReadableError extends Error {
  readonly code: ProblemCode = 'agent-not-readable';

  constructor(readonly flowId: string, cause: unknown) {
    super('The saved agent could not be read just now. It was not deleted, and nothing was changed. Try again in a moment.', { cause });
    this.name = 'AgentNotReadableError';
  }
}

/** For whoever can go on without the agent, for example because only its name is missing then. */
export function withoutUnreadable(error: unknown): null {
  if (error instanceof AgentNotReadableError) return null;
  throw error;
}
