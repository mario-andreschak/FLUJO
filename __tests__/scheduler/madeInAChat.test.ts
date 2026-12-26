/** An automation made in a chat keeps the clock of the person and the choices of the chat. Real routes, runs and files. */
import { mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ChatSetup } from '@/shared/types/chatPage';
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
const scheduler = () => jim.flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
const kept = async (id: string) => await scheduler().get(id) as PlannedExecution;
const triggerOf = async (id: string) => (await kept(id)).trigger;
let chats = 0;
const chatWith = async (setup: ChatSetup, timeZone?: string) => {
  const chat = `chat-${chats += 1}`;
  await jim.flujo.api().sendMessage(chat, { clientId: 'asks', text: 'Look for open invoices every Monday at nine', when: 'after', setup, timeZone });
  await jim.flujo.rest();
  return chat;
};
const chatFrom = (timeZone?: string) => chatWith(realSetup, timeZone);
const newFolder = async (name: string) => {
  const folder = path.join(await realpath(process.env.FLUJO_DATA_DIR!), name);
  await mkdir(folder);
  await jim.flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore').addProject(folder, false);
  return folder;
};
const withAi: ChatSetup = { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' };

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

it('is done by whoever answers in the chat, with its instructions, in its folder, and asks when the chat does', async () => {
  const folder = await newFolder('invoices');
  const chat = await chatWith({ ...withAi, instructions: 'Amounts in euros.', folder: { path: folder, name: 'invoices' }, level: 'matters' });
  const { id } = await tool('create_planned_execution', { name: 'Open invoices', cron: '0 9 * * 1', prompt: 'Which invoices are open?' }, chat);
  expect(await kept(id)).toMatchObject({ flowId: '', modelId: 'played', given: { instructions: 'Amounts in euros.' }, workFolder: folder, approvalPolicy: 'matters', tell: 'always' });

  const { record } = await scheduler().runNow(id);
  expect(record).toMatchObject({ status: 'completed', outputText: 'Done.' });
  expect(jim.flujo.ai.told.at(-1)).toMatch(/Amounts in euros\..*Which invoices are open\?/);
  const { setup } = await jim.flujo.api().openChat(record!.conversationId, {});
  expect(setup).toMatchObject({ answerer: { kind: 'ai', id: 'played' }, instructions: 'Amounts in euros.', folder: { path: folder }, level: 'matters' });
});

it('lets a named agent do the work instead, where the chat works', async () => {
  const chat = await chatWith({ ...withAi, instructions: 'Amounts in euros.', level: 'ask' });
  const { id } = await tool('create_planned_execution', { name: 'By the agent', flow: 'Agent', cron: '0 9 * * 1' }, chat);
  expect(await kept(id)).toMatchObject({ flowId: 'agent', workFolder: null, approvalPolicy: 'pause' });
  expect(await kept(id)).not.toHaveProperty('modelId');
  expect(await kept(id)).not.toHaveProperty('given');
});

it('goes on with another AI when its own is gone, and says when its folder is', async () => {
  const folder = await newFolder('gone');
  const input = { name: 'Alone', enabled: true, flowId: '', modelId: 'no longer here', prompt: 'work alone', trigger: { type: 'schedule', cron: '0 9 * * 1' }, workFolder: folder, tell: 'never' } as const;
  const { execution } = await scheduler().create(input);
  const { record } = await scheduler().runNow(execution!.id);
  expect(record).toMatchObject({ status: 'completed', outputText: 'Done.' });
  expect(await readdir(jim.flujo.inDb('chat-projects'))).not.toContain(`${record!.conversationId}.json`);

  await jim.flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore').removeProject(folder);
  expect((await scheduler().runNow(execution!.id)).record).toMatchObject({ status: 'error', reason: { kind: 'folder-gone', folder } });
});
