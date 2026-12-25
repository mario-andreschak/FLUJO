const stored = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async (key: string, fallback: unknown) => structuredClone(stored.get(key) ?? fallback)),
  saveItem: jest.fn(async (key: string, value: unknown) => { stored.set(key, structuredClone(value)); }),
  runInWriteChain: jest.requireActual('@/utils/storage/backend').runInWriteChain,
}));
jest.mock('@/backend/services/accounts/hostAccess', () => ({ mayStartHostProgram: jest.fn(async () => true) }));
const updateServerConfig = jest.fn(async () => ({}));
const mockServerConfigs: unknown[] = [];
jest.mock('@/backend/services/mcp', () => ({ mcpService: { updateServerConfig, loadServerConfigs: async () => mockServerConfigs } }));
jest.mock('@/backend/services/mcp/systemScreenshot', () => ({
  SYSTEM_SCREENSHOT_TOOL: 'system_screenshot',
  systemScreenshotEnabled: () => process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED === '1',
  hasInteractiveDesktopSession: jest.fn(() => true),
  systemScreenshotHandler: jest.fn(async () => ({ content: [{ type: 'text', text: 'picture' }] })),
}));

import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { runForCallerOf } from '@/backend/services/accounts/outsideCaller';
import { asksForBrowser, offerBrowser, setAgentPermission, takePermissionAnswer } from '@/backend/services/agentPermissions';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { withHarnessExecution, type HarnessExecutionScope } from '@/backend/services/harness/executionScope';
import { answerWithoutServer } from '@/backend/services/mcp/callWithoutServer';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { hasInteractiveDesktopSession, systemScreenshotHandler } from '@/backend/services/mcp/systemScreenshot';
import { listPendingQuestions, resolvePendingQuestion } from '@/backend/services/questionRegistry';
import { PERMISSION_ANSWERS, type AgentCapability } from '@/shared/agentPermissions';
import { waitUntil } from '../helpers/waitFor';

const config = (name: string) => createShippedServerConfig(SHIPPED_MCP_SERVERS.find(item => item.defaultName === name)!, { FLUJO_APP_ROOT: process.cwd() });
const picture = (conversationId?: string, source: 'model' | 'host' = 'model', signal?: AbortSignal) =>
  answerWithoutServer('flujo', 'system_screenshot', {}, async () => config('flujo'), source, conversationId, signal);
const openPage = (conversationId?: string, source: 'model' | 'host' = 'model') =>
  answerWithoutServer('browser', 'browser_open', {}, async () => config('browser'), source, conversationId);

const chat = (id: string, flowId: string, extra: object = {}) =>
  getConversationStates().set(id, { conversationId: id, flowId, logicalRunId: 'run-1', ...extra } as never);
async function question(conversationId: string) {
  await waitUntil(() => listPendingQuestions(conversationId).length > 0);
  const [pending] = listPendingQuestions(conversationId);
  return pending;
}
const reply = async (conversationId: string, answer: keyof typeof PERMISSION_ANSWERS) =>
  resolvePendingQuestion(conversationId, (await question(conversationId)).questionId, [[PERMISSION_ANSWERS[answer]]]);

const VARIABLES = ['FLUJO_BROWSER_ENABLED', 'FLUJO_SYSTEM_SCREENSHOT_ENABLED', 'FLUJO_EXPOSURE_MODE', 'FLUJO_MCP_APP_HOST_ORIGINS'] as const;
beforeEach(() => {
  stored.clear(); getConversationStates().clear(); jest.clearAllMocks(); mockServerConfigs.length = 0;
  for (const name of VARIABLES) delete process.env[name];
  chat('chat-a', 'agent-a'); chat('chat-b', 'agent-b');
});
afterAll(() => { for (const name of VARIABLES) delete process.env[name]; });

describe('pictures of the screen', () => {
  it('asks once for many calls, remembers this agent and still asks for another one', async () => {
    const calls = [picture('chat-a'), picture('chat-a')];
    expect((await question('chat-a')).questions[0]).toMatchObject({ permission: 'screen', options: Object.values(PERMISSION_ANSWERS) });
    expect(listPendingQuestions('chat-a')).toHaveLength(1);
    await reply('chat-a', 'agent');
    for (const result of await Promise.all(calls)) expect(result).toMatchObject({ success: true });
    expect(await picture('chat-a')).toMatchObject({ success: true });
    const other = picture('chat-b');
    await reply('chat-b', 'no');
    expect(await other).toMatchObject({ success: false });
    expect(systemScreenshotHandler).toHaveBeenCalledTimes(3);
  });

  it('takes "Not now" for the whole run and asks again in the next one', async () => {
    const first = picture('chat-a'); await reply('chat-a', 'no'); await first;
    expect(await picture('chat-a')).toMatchObject({ success: false, errorType: 'not-allowed', error: expect.stringContaining('Not now') });
    getConversationStates().get('chat-a')!.logicalRunId = 'run-2';
    const next = picture('chat-a'); await reply('chat-a', 'everyone');
    expect(await next).toMatchObject({ success: true });
    expect(await picture('chat-b')).toMatchObject({ success: true });
  });

  it('asks also for a helper and for a run nobody watches, but not where no chat is saved', async () => {
    chat('helper', 'agent-h', { approvalConversationId: 'chat-a', unattended: true });
    const helper = picture('helper'); await reply('helper', 'no'); await helper;
    chat('nightly', 'agent-n', { unattended: true });
    const nightly = picture('nightly'); await reply('nightly', 'no'); await nightly;
    chat('forgotten', 'agent-f', { unattended: true, ephemeral: true });
    expect(await picture('forgotten')).toMatchObject({ success: false, error: expect.stringContaining('Nobody is here') });
    expect(await picture(undefined)).toMatchObject({ success: false });
    expect(systemScreenshotHandler).not.toHaveBeenCalled();
  });

  it('does not wait for an answer in a test of an agent, whose chat nobody sees', async () => {
    const test = { tools: [], realTools: ['flujo::system_screenshot'], trace: [], signal: new AbortController().signal } as unknown as HarnessExecutionScope;
    expect(await withHarnessExecution(test, () => picture('chat-a'))).toMatchObject({ success: false, error: expect.stringContaining('Nobody is here') });
    expect(listPendingQuestions('chat-a')).toHaveLength(0);
  });

  it('waits as long as the person needs, and takes no silence for a no', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const call = picture('chat-a');
      await question('chat-a');
      await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      await reply('chat-a', 'agent');
      expect(await call).toMatchObject({ success: true });
    } finally { jest.useRealTimers(); }
  });

  it('closes the question of a stopped helper and takes no picture, but keeps it while another call waits', async () => {
    chat('helper', 'agent-h', { approvalConversationId: 'chat-a' });
    const first = new AbortController(); const second = new AbortController();
    const calls = [picture('helper', 'model', first.signal), picture('helper', 'model', second.signal)];
    await question('helper');
    await new Promise(resolve => setImmediate(resolve));
    first.abort();
    expect(await calls[0]).toMatchObject({ success: false, errorType: 'cancelled' });
    expect(listPendingQuestions('helper')).toHaveLength(1);
    second.abort();
    expect(await calls[1]).toMatchObject({ success: false, errorType: 'cancelled' });
    expect(listPendingQuestions('helper')).toHaveLength(0);
    expect(systemScreenshotHandler).not.toHaveBeenCalled();
    const again = picture('helper'); await reply('helper', 'agent');
    expect(await again).toMatchObject({ success: true });
  });

  it('takes no picture when the call was stopped together with the yes', async () => {
    const stop = new AbortController();
    const call = picture('chat-a', 'model', stop.signal);
    await reply('chat-a', 'agent'); stop.abort();
    expect(await call).toMatchObject({ success: false, errorType: 'cancelled' });
    expect(systemScreenshotHandler).not.toHaveBeenCalled();
  });

  it('lets the other waiting chats go on after "Always allow", in the chat or on the page', async () => {
    for (const allow of [() => reply('chat-a', 'everyone'), () => setAgentPermission('screen', { everyone: true, agents: [] })]) {
      stored.clear();
      const calls = [picture('chat-a'), picture('chat-b')];
      await question('chat-a'); await question('chat-b');
      await allow();
      for (const result of await Promise.all(calls)) expect(result).toMatchObject({ success: true });
      expect(listPendingQuestions('chat-b')).toHaveLength(0);
      expect(stored.get('agent_permissions')).toMatchObject({ screen: { everyone: true } });
    }
  });

  it('keeps every answer that is given at the same time', async () => {
    stored.set('agent_permissions', { browser: { everyone: false, agents: [] } });
    const calls = [picture('chat-a'), picture('chat-b'), openPage('chat-a')];
    await question('chat-b');
    while (listPendingQuestions('chat-a').length < 2) await new Promise(resolve => setImmediate(resolve));
    for (const id of ['chat-a', 'chat-b']) {
      for (const { questionId } of listPendingQuestions(id)) resolvePendingQuestion(id, questionId, [[PERMISSION_ANSWERS.agent]]);
    }
    await Promise.all(calls);
    const { browser, screen } = stored.get('agent_permissions') as Record<AgentCapability, { everyone: boolean; agents: string[] }>;
    expect(browser).toEqual({ everyone: false, agents: ['agent-a'] });
    expect({ ...screen, agents: [...screen.agents].sort() }).toEqual({ everyone: false, agents: ['agent-a', 'agent-b'] });
  });

  it('keeps "Always allow" when another chat answers "Allow for this agent" in the same moment', async () => {
    const calls = [picture('chat-a'), picture('chat-b')];
    const ids = [await question('chat-a'), await question('chat-b')].map(pending => pending.questionId);
    resolvePendingQuestion('chat-a', ids[0], [[PERMISSION_ANSWERS.everyone]]);
    resolvePendingQuestion('chat-b', ids[1], [[PERMISSION_ANSWERS.agent]]);
    await Promise.all(calls);
    expect(stored.get('agent_permissions')).toMatchObject({ screen: { everyone: true } });
  });

  it('keeps "Always allow" when "Allow for this agent" answers a question from before a restart', async () => {
    await setAgentPermission('screen', { everyone: true, agents: [] });
    const asked = { prompt: '', options: [], custom: false, permission: 'screen' } as const;
    await takePermissionAnswer(asked as never, getConversationStates().get('chat-a')!, { action: 'answer', answers: [[PERMISSION_ANSWERS.agent]] } as never);
    await expect(picture('chat-b')).resolves.toMatchObject({ data: { content: [{ text: 'picture' }] } });
  });

  it('is never for people from outside, even after "Always allow"', async () => {
    const first = picture('chat-a'); await reply('chat-a', 'everyone'); await first;
    jest.mocked(systemScreenshotHandler).mockClear();
    const proxied = new Request('http://localhost:4200/x', { headers: { host: 'localhost:4200', 'x-forwarded-for': '203.0.113.9' } });
    expect(await runForCallerOf(proxied, false, () => picture('chat-a'))).toMatchObject({ success: false });
    expect(await runForLinkedMachine(`m_${'A'.repeat(26)}`, () => picture('chat-a'))).toMatchObject({ success: false });
    for (const [name, value] of [['FLUJO_EXPOSURE_MODE', 'network'], ['FLUJO_MCP_APP_HOST_ORIGINS', 'https://flujo.example.com']]) {
      process.env[name] = value;
      expect(await picture('chat-a')).toMatchObject({ success: false });
      delete process.env[name];
    }
    jest.mocked(hasInteractiveDesktopSession).mockReturnValueOnce(false);
    expect(await picture('chat-a')).toMatchObject({ success: false, error: expect.stringContaining('no screen') });
    expect(systemScreenshotHandler).not.toHaveBeenCalled();
  });

  it('cannot be allowed by an answer from outside', async () => {
    const call = picture('chat-a');
    const { questionId } = await question('chat-a');
    const proxied = new Request('http://localhost:4200/x', { headers: { host: 'localhost:4200', 'x-forwarded-for': '203.0.113.9' } });
    expect(() => runForCallerOf(proxied, false, () => resolvePendingQuestion('chat-a', questionId, [[PERMISSION_ANSWERS.everyone]]))).toThrow();
    await reply('chat-a', 'no'); await call;
  });

  it('does not ask a person who may not start programs here, and leaves the administrator’s choice to the tool server', async () => {
    jest.mocked(mayStartHostProgram).mockResolvedValueOnce(false);
    expect(await picture('chat-a')).toMatchObject({ success: false, error: expect.stringContaining('admin') });
    process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED = '1';
    expect(await picture('chat-a')).toBeNull();
  });
});

describe('the browser', () => {
  it('works for every agent as before, unless the person wants to be asked', async () => {
    expect(await openPage('chat-a')).toBeNull();
    stored.set('agent_permissions', { browser: { everyone: false, agents: ['agent-b'] } });
    expect(await openPage('chat-b')).toBeNull();
    expect(await openPage('chat-a', 'host')).toBeNull();
    const call = openPage('chat-a'); await reply('chat-a', 'agent');
    expect(await call).toBeNull();
    expect(stored.get('agent_permissions')).toMatchObject({ browser: { everyone: false, agents: ['agent-b', 'agent-a'] } });
  });

  it('knows which agents have to ask first, so their runs are saved and can wait', async () => {
    mockServerConfigs.push(config('flujo'), config('browser'));
    const agent = (id: string, boundServer: string, enabledTools?: string[]) =>
      ({ id, nodes: [{ type: 'mcp', data: { properties: { boundServer, enabledTools } } }] });
    const who = async () => [
      agent('a', 'browser'), agent('b', 'flujo'), agent('c', 'flujo', ['call_mcp_tool']), agent('d', 'flujo', ['list_flows']), agent('e', 'bash'),
    ].filter(await asksForBrowser()).map(({ id }) => id);
    expect(await who()).toEqual([]);
    stored.set('agent_permissions', { browser: { everyone: false, agents: ['b'] } });
    expect(await who()).toEqual(['a', 'c']);
    process.env.FLUJO_BROWSER_ENABLED = '1';
    expect(await who()).toEqual([]);
  });

  it('lets the administrator win in both directions', async () => {
    process.env.FLUJO_BROWSER_ENABLED = '0';
    expect(await openPage('chat-a')).toMatchObject({ success: false, error: expect.stringContaining('administrator') });
    process.env.FLUJO_BROWSER_ENABLED = '1';
    stored.set('agent_permissions', { browser: { everyone: false, agents: [] } });
    expect(await openPage('chat-a')).toBeNull();
  });

  it('takes the offer back when the run is stopped', async () => {
    const stop = new AbortController();
    const offer = offerBrowser({ ...config('browser'), disabled: true }, 'chat-a', stop.signal);
    await question('chat-a');
    stop.abort();
    await expect(offer).rejects.toBe(stop.signal.reason);
    expect(listPendingQuestions('chat-a')).toHaveLength(0);
    expect(updateServerConfig).not.toHaveBeenCalled();
  });

  it('is offered in the chat when an agent needs it while the app is off', async () => {
    const off = { ...config('browser'), disabled: true };
    mockServerConfigs.push(config('flujo'), off);
    const declined = offerBrowser(off, 'chat-a'); await reply('chat-a', 'no');
    expect(await declined).toBe('declined');
    expect(updateServerConfig).not.toHaveBeenCalled();
    const allowed = offerBrowser(off, 'chat-b'); await reply('chat-b', 'agent');
    expect(await allowed).toBe('on');
    expect(updateServerConfig).toHaveBeenCalledWith('browser', { disabled: false });
    expect(await openPage('chat-b')).toBeNull();
    expect(await openPage('chat-a')).toMatchObject({ success: false });
    chat('forgotten', 'agent-f', { unattended: true, ephemeral: true });
    expect(await offerBrowser(off, 'forgotten')).toBe('unavailable');
    expect(await offerBrowser({ ...off, disabled: false }, 'chat-a')).toBe('unavailable');
  });
});
