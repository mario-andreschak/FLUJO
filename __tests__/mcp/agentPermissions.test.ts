const stored = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async (key: string, fallback: unknown) => structuredClone(stored.get(key) ?? fallback)),
  saveItem: jest.fn(async (key: string, value: unknown) => { stored.set(key, structuredClone(value)); }),
}));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/services/accounts/hostAccess', () => ({ mayStartHostProgram: jest.fn(async () => true) }));
const updateServerConfig = jest.fn(async () => ({}));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { updateServerConfig } }));
jest.mock('@/backend/services/mcp/systemScreenshot', () => ({
  SYSTEM_SCREENSHOT_TOOL: 'system_screenshot',
  systemScreenshotEnabled: () => process.env.FLUJO_SYSTEM_SCREENSHOT_ENABLED === '1',
  hasInteractiveDesktopSession: jest.fn(() => true),
  systemScreenshotHandler: jest.fn(async () => ({ content: [{ type: 'text', text: 'picture' }] })),
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { runForCallerOf } from '@/backend/services/accounts/outsideCaller';
import { offerBrowser } from '@/backend/services/agentPermissions';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { answerWithoutServer } from '@/backend/services/mcp/callWithoutServer';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { hasInteractiveDesktopSession, systemScreenshotHandler } from '@/backend/services/mcp/systemScreenshot';
import { listPendingQuestions, resolvePendingQuestion } from '@/backend/services/questionRegistry';
import { PERMISSION_ANSWERS } from '@/shared/agentPermissions';

const config = (name: string) => createShippedServerConfig(SHIPPED_MCP_SERVERS.find(item => item.defaultName === name)!, { FLUJO_APP_ROOT: process.cwd() });
const picture = (conversationId?: string, source: 'model' | 'host' = 'model') =>
  answerWithoutServer('flujo', 'system_screenshot', {}, async () => config('flujo'), source, conversationId);
const openPage = (conversationId?: string, source: 'model' | 'host' = 'model') =>
  answerWithoutServer('browser', 'browser_open', {}, async () => config('browser'), source, conversationId);

const chat = (id: string, flowId: string, extra: object = {}) =>
  FlowExecutor.conversationStates.set(id, { conversationId: id, flowId, logicalRunId: 'run-1', ...extra } as never);
async function question(conversationId: string) {
  for (let turn = 0; turn < 50 && !listPendingQuestions(conversationId).length; turn++) await new Promise(resolve => setImmediate(resolve));
  const [pending] = listPendingQuestions(conversationId);
  expect(pending).toBeDefined();
  return pending;
}
const reply = async (conversationId: string, answer: keyof typeof PERMISSION_ANSWERS) =>
  resolvePendingQuestion(conversationId, (await question(conversationId)).questionId, [[PERMISSION_ANSWERS[answer]]]);

const VARIABLES = ['FLUJO_BROWSER_ENABLED', 'FLUJO_SYSTEM_SCREENSHOT_ENABLED', 'FLUJO_EXPOSURE_MODE', 'FLUJO_MCP_APP_HOST_ORIGINS'] as const;
beforeEach(() => {
  stored.clear(); FlowExecutor.conversationStates.clear(); jest.clearAllMocks();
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
    FlowExecutor.conversationStates.get('chat-a')!.logicalRunId = 'run-2';
    const next = picture('chat-a'); await reply('chat-a', 'everyone');
    expect(await next).toMatchObject({ success: true });
    expect(await picture('chat-b')).toMatchObject({ success: true });
  });

  it('asks in the chat of the person when a helper needs it, and never without a person', async () => {
    chat('helper', 'agent-h', { approvalConversationId: 'chat-a', unattended: true });
    const helper = picture('helper'); await reply('chat-a', 'no'); await helper;
    chat('nightly', 'agent-n', { unattended: true });
    expect(await picture('nightly')).toMatchObject({ success: false, error: expect.stringContaining('Nobody is here') });
    expect(await picture(undefined)).toMatchObject({ success: false });
    expect(systemScreenshotHandler).not.toHaveBeenCalled();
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

  it('lets the administrator win in both directions', async () => {
    process.env.FLUJO_BROWSER_ENABLED = '0';
    expect(await openPage('chat-a')).toMatchObject({ success: false, error: expect.stringContaining('administrator') });
    process.env.FLUJO_BROWSER_ENABLED = '1';
    stored.set('agent_permissions', { browser: { everyone: false, agents: [] } });
    expect(await openPage('chat-a')).toBeNull();
  });

  it('is offered in the chat when an agent needs it while the app is off', async () => {
    const off = { ...config('browser'), disabled: true };
    const declined = offerBrowser(off, 'chat-a'); await reply('chat-a', 'no');
    expect(await declined).toBe('declined');
    expect(updateServerConfig).not.toHaveBeenCalled();
    const allowed = offerBrowser(off, 'chat-b'); await reply('chat-b', 'agent');
    expect(await allowed).toBe('on');
    expect(updateServerConfig).toHaveBeenCalledWith('browser', { disabled: false });
    expect(await openPage('chat-b')).toBeNull();
    expect(await openPage('chat-a')).toMatchObject({ success: false });
    chat('nightly', 'agent-n', { unattended: true });
    expect(await offerBrowser(off, 'nightly')).toBe('unavailable');
    expect(await offerBrowser({ ...off, disabled: false }, 'chat-a')).toBe('unavailable');
  });
});
