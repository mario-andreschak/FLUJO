import fs from 'node:fs/promises';
import path from 'node:path';

/** A chat as FLUJO saved it in the `db` folder of a workspace, with the messages for its AI from the message files it names. */
export async function readSavedChat(db, conversationId) {
  const chat = JSON.parse(await fs.readFile(path.join(db, 'conversations', conversationId + '.json'), 'utf8'));
  if (chat.messages.length || !chat.messageSegments) return chat;
  const folder = path.join(db, 'conversation-messages', conversationId);
  const groups = await Promise.all(chat.messageSegments.map(async ({ file }) => JSON.parse(await fs.readFile(path.join(folder, file), 'utf8'))));
  return { ...chat, messages: groups.flat().filter(message => !message.outOfContext && !message.depth) };
}
