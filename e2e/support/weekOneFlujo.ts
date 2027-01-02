import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type APIRequestContext, type PlaywrightWorkerArgs } from '@playwright/test';
import { OWNER_ACTION_HEADERS } from '../../src/frontend/utils/ownerAction';

type BrowserEnv = Awaited<
  ReturnType<typeof import('../../scripts/feature-surface-acceptance/browser-environment.mjs')['createFeatureBrowserEnvironment']>
>;
type StubServer = Awaited<
  ReturnType<typeof import('../../scripts/first-journey/stub-model.mjs')['startStubModel']>
>;

export interface WeekOneFlujo {
  baseURL: string;
  dataDir: string;
  folderPath: string;
  personaId: string;
  ticketId: string;
  thisMachineId: string;
  richChatId: string;
  ensureRichChat: () => Promise<string>;
  failedChatId: string;
  meetingChatId: string;
  deletedChatId: string;
  request: BrowserEnv['request'];
  close: () => Promise<void>;
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const step = (id: string, type: string, label: string, properties: Record<string, unknown> = {}, y = 0) => ({
  id,
  type,
  position: { x: 0, y },
  data: { label, type, properties },
});

const way = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({
  id: `${source}-${target}`,
  type: 'custom',
  source,
  sourceHandle,
  target,
  targetHandle,
});

function lastUserText(messages: unknown): string {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const entry = messages[i] as { role?: string; content?: unknown } | undefined;
    if (entry?.role !== 'user') continue;
    if (typeof entry.content === 'string') return entry.content;
    if (Array.isArray(entry.content)) {
      return entry.content
        .map(part => (typeof part === 'string' ? part : (part as { text?: string })?.text ?? ''))
        .join('');
    }
  }
  return '';
}

async function uploadAttachment(
  api: APIRequestContext,
  id: string,
  name: string,
  mimeType: string,
  bytes: Buffer,
) {
  const chunk = await api.put(`/api/uploads/${encodeURIComponent(id)}?offset=0&size=${bytes.length}`, {
    headers: { 'Content-Type': 'application/octet-stream', 'X-Flujo-Owner-Action': '1' },
    data: bytes,
  });
  expect(chunk.ok(), `upload ${id}: ${await chunk.text()}`).toBe(true);
  const named = await api.put(
    `/api/chat/attachments/${encodeURIComponent(id)}?${new URLSearchParams({ name, type: mimeType })}`,
    { headers: { 'X-Flujo-Owner-Action': '1' } },
  );
  expect(named.ok(), `attachment ${id}: ${await named.text()}`).toBe(true);
  return named.json() as Promise<{ id: string; name: string; size?: number; mimeType?: string }>;
}

export async function createWeekOneFlujo(
  playwright: PlaywrightWorkerArgs['playwright'],
): Promise<WeekOneFlujo> {
  const { createFeatureBrowserEnvironment } = await import(
    '../../scripts/feature-surface-acceptance/browser-environment.mjs'
  );
  const { STUB_MODEL_ID, planCompletion, startStubModel } = await import(
    '../../scripts/first-journey/stub-model.mjs'
  );
  const { writeUsage } = await import('../features/usage-records.mjs');
  const { removeFolder } = await import('../../bin/remove-folder.mjs');

  let stub: StubServer | undefined;
  let environment: BrowserEnv | undefined;
  try {
    stub = await startStubModel({
      plan(body) {
        const userText = lastUserText(body?.messages);
        if (userText.includes('[fail-this-turn]')) {
          throw new Error('The stand-in AI is out of order, as asked.');
        }
        const messages = Array.isArray(body?.messages) ? body.messages : [];
        const lastUserIdx = messages.findLastIndex((m: { role?: string }) => m.role === 'user');
        const hasToolResult = lastUserIdx >= 0 && messages.slice(lastUserIdx + 1).some((m: { role?: string }) => m.role === 'tool');
        if (!hasToolResult && /fixture_tool_001/i.test(userText)) {
          const tools = (Array.isArray(body?.tools) ? body.tools : [])
            .map((t: { function?: { name?: string }; name?: string }) => t?.function ?? t)
            .filter((t: { name?: string }) => t?.name);
          const match = tools.find((t: { name: string }) => t.name.endsWith('fixture_tool_001'));
          if (match) {
            return {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_fixture_001',
                type: 'function',
                function: { name: match.name, arguments: JSON.stringify({ url: 'https://example.test/weekly-notes' }) },
              }],
            };
          }
        }
        return planCompletion(body);
      },
    });

    environment = await createFeatureBrowserEnvironment({
      applicationRoot: process.env.FEATURE_BROWSER_APP_DIR,
      seed: dataDir => writeUsage(dataDir, { days: 14, ais: 6 }),
    });

    const folderPath = path.join(environment.dataDir, 'project-notes');
    await mkdir(path.join(folderPath, 'src'), { recursive: true });
    await writeFile(path.join(folderPath, 'notes.md'), '# Weekly Notes\n- Check Monday numbers\n- Send digest\n');
    await writeFile(path.join(folderPath, 'budget.csv'), 'item,amount\nhosting,42\n');
    await writeFile(path.join(folderPath, 'src', 'summary.ts'), "export const summary = 'week one';\n");

    const api = await playwright.request.newContext({
      baseURL: environment.baseURL,
      extraHTTPHeaders: OWNER_ACTION_HEADERS,
    });
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', address: string, data?: unknown) => {
      const response = await api.fetch(address, { method, ...(data === undefined ? {} : { data }) });
      expect(response.ok(), `${method} ${address} (${response.status()}): ${await response.text()}`).toBe(true);
      const text = await response.text();
      return text ? JSON.parse(text) : {};
    };

    await call('POST', '/api/projects', { action: 'add', path: folderPath });

    const ais = [
      { id: 'claude', name: STUB_MODEL_ID, displayName: 'Claude', provider: 'openai', adapter: 'openai', baseUrl: stub.url, ApiKey: 'local-stub' },
      { id: 'fast', name: 'stand-in-fast', displayName: 'Fast GPT', provider: 'openai', adapter: 'openai', baseUrl: stub.url, ApiKey: 'local-stub', folder: 'Office' },
    ];
    for (const ai of ais) await call('POST', '/api/model', ai);
    for (const id of ['old-ai', 'old-ai-2']) {
      await call('POST', '/api/model', { id, name: STUB_MODEL_ID, displayName: `Retired AI ${id}`, provider: 'openai', adapter: 'openai', baseUrl: stub.url, ApiKey: '' });
      await call('DELETE', `/api/model/${id}`);
    }

    const servers = await call('GET', '/api/mcp/servers') as Array<Record<string, unknown>>;
    const sse = servers.find(entry => entry.name === 'Feature SSE fixture');
    if (sse) await call('PUT', `/api/mcp/servers/${encodeURIComponent('Feature SSE fixture')}`, { ...sse, folder: 'Office' });
    for (const retiredApp of ['Retired App', 'Retired App 2']) {
      await call('POST', '/api/mcp/servers', { name: retiredApp, transport: 'stdio', command: 'echo', args: [], env: {}, disabled: true });
      await call('DELETE', `/api/mcp/servers/${encodeURIComponent(retiredApp)}`);
    }

    const agents = [
      {
        id: 'report',
        name: 'Weekly report',
        nodes: [
          step('start', 'start', 'Start'),
          step('gather', 'process', 'Gather facts', { boundModel: 'claude', promptTemplate: 'Gather the main facts.' }, 160),
          step('ai', 'process', 'Write it', { boundModel: 'claude', promptTemplate: 'Write the weekly report.' }, 320),
          step('end', 'finish', 'End', {}, 480),
        ],
        edges: [
          way('start', 'start-bottom', 'gather', 'process-top'),
          way('gather', 'process-bottom', 'ai', 'process-top'),
          way('ai', 'process-bottom', 'end', 'finish-top'),
        ],
      },
      {
        id: 'helper',
        name: 'Folder helper',
        folder: 'Office',
        nodes: [
          step('helper-start', 'start', 'Start'),
          step('helper-ai', 'process', 'Inspect folder', { boundModel: 'claude', promptTemplate: 'Check the folder notes.' }, 180),
          step('helper-end', 'finish', 'End', {}, 360),
        ],
        edges: [
          way('helper-start', 'start-bottom', 'helper-ai', 'process-top'),
          way('helper-ai', 'process-bottom', 'helper-end', 'finish-top'),
        ],
      },
      {
        id: 'triage',
        name: 'Ticket triage',
        nodes: [
          step('triage-start', 'start', 'Start'),
          step('triage-ai', 'process', 'Sort tickets', { boundModel: 'fast', promptTemplate: 'Sort the open tickets.' }, 180),
          step('triage-end', 'finish', 'End', {}, 360),
        ],
        edges: [
          way('triage-start', 'start-bottom', 'triage-ai', 'process-top'),
          way('triage-ai', 'process-bottom', 'triage-end', 'finish-top'),
        ],
      },
    ];
    for (const agent of agents) await call('POST', '/api/flow', agent);
    for (const id of ['old-agent', 'old-agent-2']) {
      await call('POST', '/api/flow', { ...agents[2], id, name: `Retired agent ${id}` });
      await call('DELETE', `/api/flow/${id}`);
    }

    const role = await call('POST', '/v1/roles', { name: 'Reader', prompt: 'You read books and notes aloud.' });
    const { persona } = await call('POST', '/v1/personas', {
      name: 'Mia',
      mission: 'Reads weekly notes aloud.',
      roleVersionId: role.currentVersionId,
      idempotencyKey: 'mia',
    });

    const waitChatDone = async (chatId: string, expected?: 'completed' | 'error') => {
      await expect.poll(async () => {
        const res = await api.get(`/v1/chat/conversations/${encodeURIComponent(chatId)}/open`);
        if (!res.ok()) return 'starting';
        const snap = await res.json();
        const status = snap?.row?.status as string | undefined;
        const hasRun = Boolean(snap?.run);
        if (hasRun) return 'running';
        return status ?? 'unknown';
      }, { timeout: 30_000 }).toBe(expected ?? 'completed');
    };

    const [noteFile, chartPic] = await Promise.all([
      uploadAttachment(api, randomUUID(), 'notes.txt', 'text/plain', Buffer.from('Monday numbers: 128 orders.\n')),
      uploadAttachment(api, randomUUID(), 'chart.png', 'image/png', PNG_1X1),
    ]);

    const automations = [
      { id: 'news', name: 'Morning news', flowId: 'report', trigger: { type: 'schedule', cron: '0 8 * * *' }, prompt: 'Say good morning.', saveConversations: true, enabled: true },
      { id: 'watch', name: 'Office folder watch', flowId: 'helper', folder: 'Office', trigger: { type: 'file-watch', path: folderPath, events: ['add'] }, prompt: 'Check new file.', enabled: true },
      { id: 'letters', name: 'Weekly letter', flowId: 'triage', trigger: { type: 'webhook', token: 'only-in-this-check' }, prompt: 'Send weekly letter.', enabled: false },
    ];
    for (const automation of automations) {
      await call('POST', '/api/planned-executions', automation);
    }
    for (const id of ['old-auto', 'old-auto-2']) {
      await call('POST', '/api/planned-executions', {
        id,
        name: `Retired automation ${id}`,
        flowId: 'triage',
        trigger: { type: 'schedule', cron: '0 9 * * *' },
        prompt: 'Retired.',
        enabled: false,
      });
      await call('DELETE', `/api/planned-executions/${id}`);
    }

    await Promise.all([
      (async () => {
        await call('POST', '/v1/chat/conversations/chat-rich/messages', {
          clientId: 'msg-1',
          text: 'Read notes.txt and chart.png, and use fixture_tool_001.',
          when: 'now',
          files: [noteFile, chartPic],
          setup: {
            answerer: { kind: 'ai', id: 'claude', name: 'Claude' },
            apps: [{ server: 'Feature HTTP fixture' }],
            folder: { path: folderPath, name: 'project-notes' },
            level: 'never',
          },
        });
        await waitChatDone('chat-rich', 'completed');

        await call('POST', '/v1/chat/conversations/chat-rich/messages', {
          clientId: 'msg-2',
          text: 'Write a short summary for Monday.',
          when: 'now',
        });
        await waitChatDone('chat-rich', 'completed');

        await call('POST', '/v1/chat/conversations/chat-rich/fork', {
          messageId: 'msg-2',
          corrects: true,
          id: 'chat-rich-v2',
          again: true,
        });
        await call('POST', '/v1/chat/conversations/chat-rich-v2/messages', {
          clientId: 'msg-2-again',
          text: 'Write a short summary for Monday.',
          when: 'now',
        });
        await waitChatDone('chat-rich-v2', 'completed');
      })(),
      (async () => {
        await call('POST', '/v1/chat/conversations/chat-failed/messages', {
          clientId: 'msg-fail-1',
          text: '[fail-this-turn] Check the broken feed.',
          when: 'now',
          setup: {
            answerer: { kind: 'ai', id: 'claude', name: 'Claude' },
            apps: [],
            level: 'never',
          },
        });
        await waitChatDone('chat-failed', 'error');
      })(),
      (async () => {
        await Promise.all(
          ['chat-deleted', 'chat-deleted-2'].map(async delChatId => {
            await call('POST', `/v1/chat/conversations/${delChatId}/messages`, {
              clientId: `msg-${delChatId}`,
              text: `Temporary note ${delChatId} to move to trash.`,
              when: 'now',
              setup: {
                answerer: { kind: 'ai', id: 'claude', name: 'Claude' },
                apps: [],
                level: 'never',
              },
            });
            await waitChatDone(delChatId, 'completed');
          }),
        );
        await call('POST', '/v1/chat/conversations/delete', { ids: ['chat-deleted', 'chat-deleted-2'] });
      })(),
      (async () => {
        await call('POST', '/v1/chat/conversations/chat-meeting/messages', {
          clientId: 'msg-meet-1',
          text: 'Which priorities come first next week?',
          when: 'now',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: 'Meeting' },
            apps: [],
            level: 'never',
            meeting: {
              participants: [
                { id: 'p-claude', name: 'Claude', modelId: 'claude' },
                { id: 'p-fast', name: 'Fast GPT', modelId: 'fast' },
              ],
              policy: { maxRounds: 1 },
            },
          },
        });
        await expect
          .poll(
            async () => {
              const res = await api.get('/v1/meetings/chat-meeting?events=none');
              if (!res.ok()) return 'starting';
              const { meeting } = await res.json();
              return meeting?.status ?? 'starting';
            },
            { timeout: 30_000 },
          )
          .toMatch(/^(paused|completed)$/);
      })(),
      (async () => {
        const runConvs: string[] = [];
        for (const automation of automations) {
          const { record } = await call('POST', `/api/planned-executions/${automation.id}/run`);
          if (record?.conversationId) runConvs.push(record.conversationId);
        }
        await Promise.all(runConvs.map(id => waitChatDone(id, 'completed')));
      })(),
    ]);

    const createdTicket = await call('POST', '/api/tickets', {
      title: 'Check Monday numbers',
      message: 'Compare Monday numbers with last week.',
      labels: ['finance'],
      source: 'person',
    });
    const deletedTicket1 = await call('POST', '/api/tickets', {
      title: 'Retired reminder',
      message: 'Archive old drafts.',
      source: 'person',
    });
    const deletedTicket2 = await call('POST', '/api/tickets', {
      title: 'Retired reminder 2',
      message: 'Archive older drafts.',
      source: 'person',
    });
    await call('DELETE', '/api/tickets', { ids: [deletedTicket1.id, deletedTicket2.id] });

    await call('POST', '/v1/chat/new-chat', {
      answerer: { kind: 'ai', id: 'claude', name: 'Claude' },
      folder: { path: folderPath, name: 'project-notes' },
    });

    const fleet = await call('GET', '/api/fleet');
    const thisMachineId = String(fleet?.thisMachine?.machineId ?? '');

    let activeRichChatId = 'chat-rich-v2';
    let richSeq = 0;
    const seedRichPair = async (prefix: string): Promise<string> => {
      const baseId = `${prefix}-base`;
      const forkedId = `${prefix}-v2`;
      const [freshNote, freshPic] = await Promise.all([
        uploadAttachment(api, randomUUID(), 'notes.txt', 'text/plain', Buffer.from('Monday numbers: 128 orders.\n')),
        uploadAttachment(api, randomUUID(), 'chart.png', 'image/png', PNG_1X1),
      ]);
      await call('POST', `/v1/chat/conversations/${baseId}/messages`, {
        clientId: 'msg-1',
        text: 'Read notes.txt and chart.png, and use fixture_tool_001.',
        when: 'now',
        files: [freshNote, freshPic],
        setup: {
          answerer: { kind: 'ai', id: 'claude', name: 'Claude' },
          apps: [{ server: 'Feature HTTP fixture' }],
          folder: { path: folderPath, name: 'project-notes' },
          level: 'never',
        },
      });
      await waitChatDone(baseId, 'completed');
      await call('POST', `/v1/chat/conversations/${baseId}/messages`, {
        clientId: 'msg-2',
        text: 'Write a short summary for Monday.',
        when: 'now',
      });
      await waitChatDone(baseId, 'completed');
      await call('POST', `/v1/chat/conversations/${baseId}/fork`, {
        messageId: 'msg-2',
        corrects: true,
        id: forkedId,
        again: true,
      });
      await call('POST', `/v1/chat/conversations/${forkedId}/messages`, {
        clientId: 'msg-2-again',
        text: 'Write a short summary for Monday.',
        when: 'now',
      });
      await waitChatDone(forkedId, 'completed');
      return forkedId;
    };

    const ensureRichChat = async (): Promise<string> => {
      const res = await api.get(`/v1/chat/conversations/${encodeURIComponent(activeRichChatId)}/open`);
      if (res.ok()) {
        const snap = await res.json();
        const msgs = Array.isArray(snap?.messages) ? snap.messages : [];
        const deleted = Boolean(snap?.row?.deletedAt);
        if (!deleted && msgs.length >= 2) {
          return activeRichChatId;
        }
      }
      richSeq += 1;
      activeRichChatId = await seedRichPair(`chat-rich-r${richSeq}`);
      return activeRichChatId;
    };

    const env = environment;
    const runningStub = stub;
    return {
      baseURL: env.baseURL,
      dataDir: env.dataDir,
      folderPath,
      personaId: String(persona.id),
      ticketId: String(createdTicket.id),
      thisMachineId,
      get richChatId() {
        return activeRichChatId;
      },
      ensureRichChat,
      failedChatId: 'chat-failed',
      meetingChatId: 'chat-meeting',
      deletedChatId: 'chat-deleted',
      request: env.request,
      async close() {
        await api.dispose().catch(() => undefined);
        try {
          await env.close();
        } finally {
          await runningStub.close().catch(() => undefined);
          await removeFolder(env.dataDir).catch(() => undefined);
        }
      },
    };
  } catch (error) {
    await environment?.close().catch(() => undefined);
    if (environment?.dataDir) await rm(environment.dataDir, { recursive: true, force: true }).catch(() => undefined);
    await stub?.close().catch(() => undefined);
    throw error;
  }
}
