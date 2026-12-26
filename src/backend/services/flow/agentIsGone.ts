import { AgentNotReadableError } from './agentNotReadable';
import { flowService } from './index';

/** Whether an agent was deleted. One that cannot be read just now was not. */
export async function agentIsGone(flowId: string): Promise<boolean> {
  try {
    return !await flowService.getFlow(flowId);
  } catch (error) {
    if (error instanceof AgentNotReadableError) return false;
    throw error;
  }
}
