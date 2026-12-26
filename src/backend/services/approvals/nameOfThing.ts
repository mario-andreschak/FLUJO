import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { linkName, listLinks } from '@/backend/services/fleet/links';
import { flowService } from '@/backend/services/flow';
import { flujoToolIsAbout } from '@/shared/flujoTools';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/approvals/nameOfThing');

const lookedUpBy: Record<string, (id: string) => Promise<string | undefined>> = {
  flow: async id => (await flowService.getFlow(id))?.name,
  persona_id: async id => (await getPersona(id))?.name,
  conversation: async id => (await openConversationIndex()).get(id)?.title,
  machine: async id => {
    const link = (await listLinks()).find(({ machineId }) => machineId === id);
    return link && linkName(link);
  },
  execution: nameOfAutomation,
  id: nameOfAutomation,
};

/** The scheduler starts chats, and chats ask what this file answers. */
async function nameOfAutomation(id: string): Promise<string | undefined> {
  const { getSchedulerService } = await import('@/backend/services/scheduler');
  return (await getSchedulerService().listConfigs()).find(execution => execution.id === id)?.name;
}

/** What people call the agent, automation, chat or machine that a call to FLUJO's own app is about. An AI may name its id. */
export async function nameOfThing(tool: string, given: Record<string, unknown>): Promise<string | undefined> {
  const named = flujoToolIsAbout(tool, given);
  const by = named && Object.keys(lookedUpBy).find(argument => typeof given[argument] === 'string' && (given[argument] as string).trim() === named);
  if (!by) return named;
  try {
    return await lookedUpBy[by](named) || named;
  } catch (error) {
    log.warn(`Could not look up the name of ${named}`, error);
    return named;
  }
}
