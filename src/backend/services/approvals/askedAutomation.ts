import { flowService } from '@/backend/services/flow';
import { theOneMeant } from '@/shared/apiNames';
import type { AskedCall } from '@/shared/types/approval';
import { flowsMeantBy } from '@/shared/types/flow/apiName';
import type { TriggerConfig } from '@/shared/types/plannedExecution';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/approvals/askedAutomation');

type Given = Readonly<Record<string, unknown>>;

/** The automation tools take a whole start, or only its times. */
function startIn({ trigger, cron }: Given): TriggerConfig | undefined {
  if (trigger && typeof trigger === 'object') return trigger as TriggerConfig;
  return typeof cron === 'string' ? { type: 'schedule', cron } : undefined;
}

async function nameOfAgent(ref: unknown): Promise<string | undefined> {
  return typeof ref === 'string' ? theOneMeant(ref, flowsMeantBy(ref.trim(), await flowService.loadFlows()))?.name : undefined;
}

/** The scheduler starts chats, and chats ask what this file answers. */
const scheduler = async () => (await import('@/backend/services/scheduler')).getSchedulerService();

export async function nameOfAutomation(id: string): Promise<string | undefined> {
  return (await (await scheduler()).listConfigs()).find(execution => execution.id === id)?.name;
}

/** The start with names in it. One that is not whole yet cannot be said in a sentence, so it stays in the details. */
async function startToRead(given: Given): Promise<TriggerConfig | undefined> {
  const start = startIn(given);
  const { whatIsWrongWithStart } = await import('@/backend/services/scheduler/startCheck');
  if (!start || whatIsWrongWithStart(start) !== null) return undefined;
  if (start.type !== 'flow-event' || start.source.topic !== undefined) return start;
  const { executionId, flowId, flowName } = start.source;
  return { ...start, source: { flowName: executionId ? await nameOfAutomation(executionId) : flowName ?? await nameOfAgent(flowId) } };
}

/** Who will do the work of an automation and what starts it, as far as FLUJO understands what the AI asked for. */
export async function askedAutomation(tool: string, given: Given): Promise<Pick<AskedCall, 'who' | 'start'>> {
  if (tool !== 'create_planned_execution' && tool !== 'update_planned_execution') return {};
  const orNothing = (error: unknown) => {
    log.warn('The question about an automation names less, because something in it could not be read', error);
    return undefined;
  };
  const [who, start] = await Promise.all([nameOfAgent(given.flowId ?? given.flow).catch(orNothing), startToRead(given).catch(orNothing)]);
  return { ...(who ? { who } : {}), ...(start ? { start } : {}) };
}
