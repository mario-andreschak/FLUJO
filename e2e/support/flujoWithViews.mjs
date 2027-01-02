import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { removeFolder } from '../../bin/remove-folder.mjs';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { planCompletion, startStubModel, STUB_MODEL_ID } from '../../scripts/first-journey/stub-model.mjs';
import { startBoardsApp } from './boardsApp.mjs';

const wordsOf = ({ content }) => typeof content === 'string' ? content : JSON.stringify(content);

/**
 * The finished build of FLUJO with the app "Boards" and an AI that shows a board when a message says "show" and the topic.
 * `asked` is everything the AI was sent.
 */
export async function openFlujoWithViews() {
  const asked = [];
  const app = await startBoardsApp();
  const ai = await startStubModel({
    plan(body) {
      asked.push(body.messages);
      const last = body.messages.findLastIndex(({ role }) => role === 'user');
      const topic = /\bshow (\w+)/i.exec(wordsOf(body.messages[last]))?.[1];
      const tool = body.tools?.find(({ function: { name } }) => name.endsWith('show_board'));
      if (!topic || !tool || body.messages.slice(last + 1).some(({ role }) => role === 'tool')) return planCompletion({ messages: body.messages });
      return { role: 'assistant', content: null, tool_calls: [{
        id: `call_${asked.length}`, type: 'function', function: { name: tool.function.name, arguments: JSON.stringify({ topic }) },
      }] };
    },
  });
  const environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR, initialConnections: 'ui' });
  const { request } = environment;
  await environment.configureServers({ Boards: {
    transport: 'streamable', serverUrl: app.url, headers: {}, env: {}, disabled: false, enableMcpApps: true, rootPath: '',
    _buildCommand: '', _installCommand: '',
  } });
  await request('/api/model', {
    id: 'claude', name: STUB_MODEL_ID, displayName: 'Claude', provider: 'openai', adapter: 'openai', baseUrl: ai.url, ApiKey: 'local-stub',
  });
  const chatSays = async (chat, text) => {
    await request(`/v1/chat/conversations/${chat}/messages`, {
      clientId: randomUUID(), text, when: 'now',
      setup: { answerer: { kind: 'ai', id: 'claude', name: 'Claude' }, apps: [{ server: 'Boards' }], level: 'never' },
    });
    await expect.poll(async () => {
      const { row, run } = await request(`/v1/chat/conversations/${chat}/open`);
      return run ? 'running' : row.status;
    }, { timeout: 30_000 }).toBe('completed');
  };
  return {
    baseURL: environment.baseURL, request, app, asked, chatSays,
    /** What the AI was sent last, as words. */
    lastAsked: () => JSON.stringify(asked.at(-1) ?? []),
    async close() {
      await environment.close();
      await Promise.all([ai.close(), app.close()]);
      await removeFolder(environment.dataDir);
    },
  };
}
