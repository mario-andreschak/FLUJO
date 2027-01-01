import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { CONVERSATION_SUMMARY_VERSION } from '../../src/shared/types/conversationSummary';
import { removeFolder } from '../../bin/remove-folder.mjs';

export const CHATS = 10_000;
export const MINUTE = 60_000;

/** The chats, and the list FLUJO has saved of them, so that it does not have to read every chat first. */
async function writeChats(dataDir) {
  const db = path.join(dataDir, 'workspaces', 'default-workspace', 'db');
  const folder = path.join(db, 'conversations');
  await fs.mkdir(folder, { recursive: true });
  const now = Date.now();
  const saved = [];
  const write = async (id, title, at, more = {}) => {
    const facts = { title, flowId: 'agent', status: 'completed', createdAt: at, updatedAt: at, lastUserMessageAt: at };
    const file = path.join(folder, `${id}.json`);
    await fs.writeFile(file, JSON.stringify({ conversationId: id, messages: [], ...facts, ...more }));
    const { mtimeMs, size } = await fs.stat(file);
    if (!more.status) saved.push(JSON.stringify([id, { id, ...facts, ...more }, { mtimeMs, size }]));
  };
  await write('waiting', 'Publish the release notes of version 3.52 on every page', now - MINUTE, {
    status: 'awaiting_tool_approval',
    pendingToolCalls: [{ id: 'call-1', type: 'function', function: { name: 'publish_page', arguments: '{}' } }],
  });
  for (const name of ['Reader', 'Writer', 'Tester']) {
    await write(`helper-${name}`, name, now - 30 * MINUTE * 61, { parentConversationId: 'chat-60', rootConversationId: 'chat-60' });
  }
  for (let start = 0; start < CHATS; start += 500) {
    await Promise.all(Array.from({ length: 500 }, (_, index) => {
      const number = start + index;
      return write(`chat-${number}`, `Chat ${number}`, now - 30 * MINUTE * (number + 1));
    }));
  }
  await fs.writeFile(path.join(db, 'conversation-index.json'),
    [`[${JSON.stringify({ version: CONVERSATION_SUMMARY_VERSION })}`, ...saved.map((line) => `,${line}`), ']'].join('\n'));
}

/** A FLUJO of its own whose list of 10,000 chats is read. Closing it takes the chats away too. */
export async function openWithManyChats() {
  const environment = await createFeatureBrowserEnvironment({
    applicationRoot: process.env.FEATURE_BROWSER_APP_DIR, seed: writeChats,
  });
  await expect.poll(async () => (await environment.request('/v1/chat/conversations/list?limit=1')).total,
    { timeout: 5 * MINUTE }).toBe(CHATS + 1);
  return {
    ...environment,
    async close() {
      await environment.close();
      await removeFolder(environment.dataDir);
    },
  };
}
