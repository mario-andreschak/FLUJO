/**
 * What a chat needs can be deleted while its window is open: its AI, its agent, an app, the machine of its AI. The window
 * hears of it at once, by the name the thing had last, with what brings it back and with what it goes on meanwhile. Once
 * it is back the chat says nothing any more. A window that was away hears it when it comes back.
 */
import type { ChatPageWord, ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import type { MissingInChat } from '@/shared/types/gone';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const deletes = () => jim.flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
const models = () => jim.flujo.part<typeof import('@/backend/services/model')>('backend/services/model').modelService;
const restore = (id: string) => fetch(`/api/trash/${id}/restore`, { method: 'POST' }).then(({ status }) => expect(status).toBe(200));

/** A window that shows the chat, as its store keeps it. */
async function openWindow(from?: number) {
  const { setup, at } = await jim.open();
  let shown: ChatSetup = setup;
  let position = from ?? at.chat;
  const close = jim.flujo.api().stream(() => ({ list: at.list, matters: at.matters, chat: jim.chat, from: position }), {
    onWord: (word: ChatPageWord) => {
      if (word.type === 'setup') shown = word.data.setup;
      if ('seq' in word.data && typeof word.data.seq === 'number') position = word.data.seq;
    },
    onLost: () => undefined,
  });
  const saysMissing = (missing: Partial<MissingInChat> | undefined) => waitUntil(
    () => (missing === undefined ? shown.missing === undefined : JSON.stringify(shown.missing ?? null).includes(JSON.stringify(missing).slice(1, -1))),
    { timeoutMs: 20_000, waitingFor: `${JSON.stringify(missing)} instead of ${JSON.stringify(shown.missing)}` });
  return { close, saysMissing, position: () => position, shown: () => shown };
}

async function begin(chat: string, setup: ChatSetup): Promise<void> {
  jim.chat = chat;
  jim.setup = setup;
  await jim.send('first');
  await jim.isDone();
}


it('an AI that is deleted is named in every open window with the one that answers meanwhile, and the line goes when it is back', async () => {
  await models().addModel({ id: 'going', name: 'going', displayName: 'Quick one', provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1', ApiKey: 'x' } as unknown as Model);
  await begin('ai-goes', realSetup);
  await jim.flujo.api().changeSetup('ai-goes', { ...realSetup, answerer: { kind: 'ai', id: 'going', name: '' } });
  const windows = [await openWindow(), await openWindow()];
  expect((await models().deleteModel('going')).success).toBe(true);
  for (const window of windows) await window.saysMissing({ kind: 'ai', id: 'going', name: 'Quick one' });
  const { missing } = windows[0].shown();
  expect(missing).toMatchObject({ trashId: expect.any(String), goesOnWith: { kind: 'ai', name: expect.any(String) } });
  await restore(missing!.trashId!);
  for (const window of windows) await window.saysMissing(undefined);
  windows.forEach(({ close }) => close());
});

it('an agent that is deleted while the window is away is named when the window comes back, also after another one looked', async () => {
  const agent = (await deletes().getFlow('agent'))!;
  expect((await deletes().saveFlow({ ...agent, id: 'leaving', name: 'Night watch' })).success).toBe(true);
  await begin('agent-goes', { ...realSetup, answerer: { kind: 'agent', id: 'leaving', name: '' } });
  const sleeper = await openWindow();
  sleeper.close();
  expect((await fetch('/api/flow/leaving', { method: 'DELETE' })).ok).toBe(true);
  const other = await openWindow();
  await other.saysMissing({ kind: 'agent', id: 'leaving', name: 'Night watch' });

  const back = await openWindow(sleeper.position());
  await back.saysMissing({ kind: 'agent', id: 'leaving' });
  expect(back.shown().missing).toMatchObject({ goesOnWith: { kind: 'copy' } });
  await restore(back.shown().missing!.trashId!);
  await back.saysMissing(undefined);
  await other.saysMissing(undefined);
  other.close();
  back.close();
});

it('an agent with memory that is deleted leaves nobody who answers, and answers again once it is back', async () => {
  await begin('jim-goes', await jim.newJim('jim-goes'));
  const window = await openWindow();
  expect((await fetch(`/v1/personas/${jim.setup.answerer.id}`, { method: 'DELETE' })).status).toBe(200);
  await window.saysMissing({ kind: 'memory', id: jim.setup.answerer.id, name: 'Jim' });
  expect(window.shown().missing).not.toHaveProperty('goesOnWith');
  await restore(window.shown().missing!.trashId!);
  await window.saysMissing(undefined);
  window.close();
  await jim.send('second');
  await jim.isDone();
  expect(await jim.said()).toEqual(['first', 'second']);
});

it('says of every kind of thing whether it is here, and what is known of it when it is not', async () => {
  const ask = async (kind: string, id: string) => (await fetch(`/api/missing?${new URLSearchParams({ kind, id })}`)).json() as Promise<{ gone: unknown }>;
  expect(await ask('agent', 'agent')).toEqual({ gone: [] });
  for (const kind of ['ai', 'agent', 'memory', 'app', 'automation', 'machine']) {
    expect(await ask(kind, 'never-was-here')).toEqual({ gone: [{ kind, id: 'never-was-here', name: '' }] });
  }
  expect((await fetch('/api/missing?kind=moon&id=1')).status).toBe(400);
});
