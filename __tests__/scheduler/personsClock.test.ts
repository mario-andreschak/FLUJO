/** Nine o'clock said in a chat is nine o'clock where the person is. Real routes, runs and files; FLUJO's clock is in UTC. */
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';

jest.setTimeout(120_000);

const jim = chatWithJim();
const tool = async (name: string, args: object, chat?: string) => {
  const { internalCallTool } = jim.flujo.part<typeof import('@/backend/services/mcp/internalTools')>('backend/services/mcp/internalTools');
  const { content } = await internalCallTool({} as never, name, args as Record<string, unknown>, undefined, chat && `conversation:${chat}`);
  const { error, id } = JSON.parse((content[0] as { text: string }).text) as { id: string; error?: string };
  if (error) throw new Error(error);
  return { id };
};
const triggerOf = async (id: string) => {
  const scheduler = jim.flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
  return (await scheduler.get(id) as PlannedExecution).trigger;
};
const chatFrom = async (timeZone?: string) => {
  const chat = `chat-${timeZone?.replace('/', '-')}`;
  await jim.flujo.api().sendMessage(chat, { clientId: 'asks', text: 'Look for open invoices every Monday at nine', when: 'after', setup: realSetup, timeZone });
  await jim.flujo.rest();
  return chat;
};

it('takes the clock of the person who asked, and keeps it when the time changes', async () => {
  const chat = await chatFrom('Europe/Berlin');
  const { id } = await tool('create_planned_execution', { name: 'Invoices', flow: 'Agent', cron: '0 9 * * 1' }, chat);
  expect(await triggerOf(id)).toEqual({ type: 'schedule', cron: '0 9 * * 1', timezone: 'Europe/Berlin' });

  const abroad = await chatFrom('Asia/Tokyo');
  await tool('update_planned_execution', { execution: id, cron: '0 10 * * 1' }, abroad);
  expect(await triggerOf(id)).toMatchObject({ cron: '0 10 * * 1', timezone: 'Europe/Berlin' });
  await tool('update_planned_execution', { execution: id, trigger: { type: 'schedule', cron: '0 8 * * 1', timezone: 'Asia/Tokyo' } }, chat);
  expect(await triggerOf(id)).toMatchObject({ cron: '0 8 * * 1', timezone: 'Asia/Tokyo' });
});

it('follows the clock of FLUJO when nobody said where they are, or a place that does not exist', async () => {
  for (const chat of [undefined, await chatFrom(), await chatFrom('Middle/Earth')]) {
    const { id } = await tool('create_planned_execution', { name: `Invoices ${chat}`, flow: 'Agent', cron: '0 9 * * 1' }, chat);
    expect(await triggerOf(id)).toEqual({ type: 'schedule', cron: '0 9 * * 1' });
  }
});
