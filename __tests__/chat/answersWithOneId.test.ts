/** The first FLUJO that showed Codex writing gave answers of later turns the same id. All of them stay in the chat, and the AI hears them. */
import { promises as fs } from 'node:fs';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { RealChatServer, realSetup } from '../helpers/realChatServer';

jest.setTimeout(120_000);

const chat = 'old';
const oldId = 'stream_codex_item_0';
let flujo: RealChatServer;
beforeAll(async () => {
  flujo = await RealChatServer.start();
  flujo.ai.thinks = true;
});
afterAll(() => flujo.close());

async function ask(clientId: string, answer: string): Promise<void> {
  const text = `What is ${clientId}?`;
  await flujo.api().sendMessage(chat, { clientId, text, when: 'after', setup: realSetup });
  await flujo.ai.goOn(text, answer);
  await flujo.rest();
}

/** Saves the chat as that FLUJO did: in one file, and its answers with one id. */
async function makeOld(): Promise<void> {
  const [file, log] = [flujo.inDb('conversations', `${chat}.json`), flujo.inDb('conversation-logs', `${chat}.jsonl`)];
  const { messageSegments, coveredLogPosition: _covered, ...saved } = JSON.parse(await fs.readFile(file, 'utf8')) as SharedState & {
    messageSegments: Array<{ file: string }>; coveredLogPosition: unknown;
  };
  const parts = await Promise.all(messageSegments.map(async segment =>
    JSON.parse(await fs.readFile(flujo.inDb('conversation-messages', chat, segment.file), 'utf8')) as FlujoChatMessage[]));
  const messages = parts.flat();
  const answers = messages.filter(({ role }) => role === 'assistant').map(({ id }) => id);
  const withOldId = (text: string) => answers.reduce((all, id) => all.replaceAll(`"${id}"`, `"${oldId}"`), text);
  await fs.writeFile(file, withOldId(JSON.stringify({ ...saved, messages })));
  await fs.writeFile(log, withOldId(await fs.readFile(log, 'utf8')));
  await fs.rm(flujo.inDb('conversation-messages', chat), { recursive: true });
}

it('keeps each answer when the chat goes on', async () => {
  await ask('one', 'One it is.');
  await ask('two', 'Two it is.');
  await flujo.restart(makeOld);
  await ask('three', 'Three it is.');
  await ask('four', 'Four it is.');

  const answers = ['One it is.', 'Two it is.', 'Three it is.'];
  for (const answer of answers) expect(flujo.ai.told.at(-1)).toContain(answer);
  const { messages } = await flujo.api().openChat(chat, {});
  expect(messages.filter(({ role }) => role === 'assistant').map(({ content }) => content)).toEqual([...answers, 'Four it is.']);
});
