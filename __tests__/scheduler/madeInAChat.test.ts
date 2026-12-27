/** An automation made in a chat keeps the clock of the person and the choices of the chat. Real routes, runs and files. */
import { mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const tool = async (name: string, args: object, chat?: string, isOwner = false) => {
  const { internalCallTool } = jim.flujo.part<typeof import('@/backend/services/mcp/internalTools')>('backend/services/mcp/internalTools');
  const { content } = await internalCallTool({} as never, name, args as Record<string, unknown>, undefined, chat && `conversation:${chat}`, undefined, isOwner);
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

it('asks only when it matters, also with instructions of its own', async () => {
  const { execution } = await scheduler().create({
    name: 'Keeps a note', enabled: true, flowId: 'agent', prompt: 'keep a note', trigger: { type: 'schedule', cron: '0 9 * * 1' },
    given: { instructions: 'Amounts in euros.' }, approvalPolicy: 'matters', tell: 'always',
  });
  jim.flujo.ai.thinks = true;
  const running = scheduler().runNow(execution!.id);
  await jim.flujo.ai.goOn('keep a note', [{ name: 'call_mcp_tool', args: { server: 'flujo', tool: 'kv_set', args: { name: 'note', value: 'seen' } } }]);
  jim.flujo.ai.thinks = false;
  const { record } = await running;
  expect(record).toMatchObject({ status: 'completed', outputText: 'Done.' });
  expect((await jim.flujo.api().openChat(record!.conversationId, {})).setup).toMatchObject({ level: 'matters', instructions: 'Amounts in euros.' });
});

it('is made for the agent with memory that answers, and works in its folder', async () => {
  const folder = await newFolder('letters');
  const setup = await jim.newJim('letters');
  const chat = await chatWith(setup);
  await expect(tool('create_planned_execution', { name: 'Letters', cron: '0 9 * * 1' }, chat)).rejects.toThrow(/Only the person this FLUJO belongs to/);
  const made = await tool('create_planned_execution', { name: 'Letters in the chat', cron: '0 9 * * 1' }, chat, true);
  expect(await kept(made.id)).toMatchObject({ personaId: setup.answerer.id });

  const { core } = await (await fetch(`/v1/personas/${setup.answerer.id}/composition`)).json() as { core: { effectiveFlowRef: string } };
  const input = { name: 'Letters', enabled: true, flowId: core.effectiveFlowRef, personaId: setup.answerer.id, prompt: 'sort the letters', trigger: { type: 'schedule', cron: '0 9 * * 1' }, workFolder: folder, tell: 'always' } as const;
  const { execution, error } = await scheduler().create(input);
  expect(error).toBeUndefined();
  const { record } = await scheduler().runNow(execution!.id);
  expect(record).toMatchObject({ status: 'completed' });
  const { setup: worked } = await jim.flujo.api().openChat(record!.conversationId, {});
  expect(worked).toMatchObject({ answerer: { kind: 'memory', id: setup.answerer.id }, folder: { path: folder } });

  await jim.flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore').removeProject(folder);
  expect((await scheduler().runNow(execution!.id)).record).toMatchObject({ status: 'error', reason: { kind: 'folder-gone', folder } });
});

it('is asked about with the names of who works and what starts it, and says nothing it did not understand', async () => {
  const asked = (args: object, name = 'create_planned_execution') =>
    jim.flujo.part<typeof import('@/backend/services/approvals/askedAutomation')>('backend/services/approvals/askedAutomation').askedAutomation(name, args as Record<string, unknown>);
  const { execution } = await scheduler().create({ name: 'Morning mail', enabled: true, flowId: 'agent', prompt: 'x', trigger: { type: 'schedule', cron: '0 9 * * 1' } });
  expect(await asked({ flow: 'agent', cron: '0 9 * * 1' })).toEqual({ who: 'Agent', start: { type: 'schedule', cron: '0 9 * * 1' } });
  expect((await asked({ trigger: { type: 'flow-event', source: { flowId: 'agent' }, on: ['completed'] } })).start).toMatchObject({ source: { flowName: 'Agent' } });
  expect((await asked({ trigger: { type: 'flow-event', source: { executionId: execution!.id }, on: ['completed'] } })).start).toMatchObject({ source: { flowName: 'Morning mail' } });
  for (const args of [
    { cron: 'when I say so' }, { cron: '' }, { flow: '0b0c7a56-gone' }, { trigger: 'daily' }, { trigger: {} }, { trigger: { type: 'weekly' } },
    ...['schedule', 'file-watch', 'mcp-poll', 'mcp-event', 'url-watch', 'flow-event'].map(type => ({ trigger: { type } })),
    { trigger: { type: 'schedule', cron: 5 } }, { trigger: { type: 'file-watch', path: '/in', events: ['created'] } }, { trigger: { type: 'file-watch', path: 5, events: ['add'] } },
  ]) expect([args, await asked(args)]).toEqual([args, {}]);
  expect(await asked({ cron: '0 9 * * 1' }, 'delete_planned_execution')).toEqual({});
});

it('lets a named agent do the work instead, where the chat works', async () => {
  const chat = await chatWith({ ...withAi, instructions: 'Amounts in euros.', level: 'ask' });
  const { id } = await tool('create_planned_execution', { name: 'By the agent', flow: 'Agent', cron: '0 9 * * 1' }, chat);
  expect(await kept(id)).toMatchObject({ flowId: 'agent', workFolder: null, approvalPolicy: 'pause' });
  expect(await kept(id)).not.toHaveProperty('modelId');
  expect(await kept(id)).not.toHaveProperty('given');
});

it('counts as using its agent, also when its chat is gone', async () => {
  const usedAt = async () => (await jim.flujo.part<typeof import('@/backend/services/flow/agentList')>('backend/services/flow/agentList').listAgents(true)).find(({ id }) => id === 'agent')?.usedAt;
  const before = await usedAt();
  const { execution } = await scheduler().create({ name: 'Quiet', enabled: true, flowId: 'agent', prompt: 'work quietly', trigger: { type: 'schedule', cron: '0 9 * * 1' }, tell: 'never' });
  const { record } = await scheduler().runNow(execution!.id);
  expect(record).toMatchObject({ status: 'completed' });
  await jim.flujo.part<typeof import('@/backend/execution/flow/deleteConversations')>('backend/execution/flow/deleteConversations').deleteConversations([record!.conversationId!], 'never', 'helpers-too');
  expect(await usedAt()).toBe(Date.parse(record!.firedAt));
  expect(await usedAt()).toBeGreaterThan(before ?? 0);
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

it('says while it works since when, in which chat and what it waits for, and can be stopped there', async () => {
  jim.flujo.ai.thinks = true;
  const { execution } = await scheduler().create({ name: 'Long', enabled: true, flowId: '', modelId: 'played', prompt: 'take your time', trigger: { type: 'schedule', cron: '0 9 * * 1' }, tell: 'always' });
  const isRun = scheduler().runNow(execution!.id);
  await waitUntil(() => jim.flujo.ai.isThinkingAbout('take your time'), { waitingFor: 'the AI to be asked' });
  const runs = async () => (await scheduler().list()).find(entry => entry.execution.id === execution!.id)!.now;
  const [run, ...others] = await runs();
  expect(others).toEqual([]);
  expect(run).toMatchObject({ since: expect.any(String), conversationId: expect.any(String), hasChat: true, waits: {} });

  const retryAt = Date.now() + 60_000;
  jim.flujo.part<typeof import('@/backend/execution/flow/engine/ExecutionEventBus')>('backend/execution/flow/engine/ExecutionEventBus').executionEventBus
    .emit(run.conversationId!, { type: 'recovery:retry', attempt: 2, waitingSince: Date.now(), retryAt, failure: { message: 'busy', retryable: true } } as never);
  expect((await runs())[0].waits).toEqual({ retryAt });

  const { status } = await fetch(`/v1/chat/conversations/${run.conversationId}/cancel`, { method: 'POST' });
  expect(status).toBe(200);
  jim.flujo.ai.thinks = false;
  expect((await isRun).record).toMatchObject({ status: 'error', reason: { kind: 'stopped' } });
  expect(await runs()).toEqual([]);
});
