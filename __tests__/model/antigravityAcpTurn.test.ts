import type { PromptResponse } from '@agentclientprotocol/sdk/unstable';
import prompt from './fixtures/agyAcp/prompt-text.json';
import permission from './fixtures/agyAcp/mcp-tool-permission.json';
import notices from './fixtures/agyAcp/error-notices.json';

jest.mock('@/backend/services/model/adapters/antigravityAcpPool', () => ({ markAntigravitySignInRequired: jest.fn() }));
jest.mock('@/backend/services/accounts/hostAccess', () => ({ mayUseComputerSignIn: jest.fn(async () => true) }));

import { markAntigravitySignInRequired, type AntigravityLease, type AntigravityTurnBinding } from '@/backend/services/model/adapters/antigravityAcpPool';
import type { AgySessionUpdate } from '@/backend/services/model/adapters/antigravityAcpConnection';
import {
  AntigravityAcpTurn, antigravityToolGuide, classifyAntigravityTool, frameAntigravityPrompt, mapAntigravityUsage, reportedAntigravityCounters,
} from '@/backend/services/model/adapters/antigravityAcpTurn';
import { AntigravityRounds } from '@/backend/services/model/adapters/antigravityRounds';
import { isRuntimeTurnLimit } from '@/backend/execution/flow/runPassGuard';
import { _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';

const recordedUpdates = prompt.updates.map(message => message.params.update as AgySessionUpdate);
const recordedUsage = (prompt.reply as { result: PromptResponse }).result.usage!;

interface Script {
  binding: AntigravityTurnBinding;
  text: string;
  index: number;
  cancelled: Promise<void>;
}

function setup(script: (context: Script) => Promise<PromptResponse>, options: { tools?: string[]; maxRounds?: number; account?: boolean } = {}) {
  let binding!: AntigravityTurnBinding;
  let cancelTurn!: () => void;
  let cancelled!: () => void;
  const cancelSignal = new Promise<void>(resolve => { cancelled = resolve; });
  const prompts: string[] = [];
  const lease = {
    sessionId: 's1', profile: { id: 'account', mode: 'account', root: 'r', geminiDir: 'g', workDir: 'w', logDir: 'l' },
    continued: false, models: undefined, agentVersion: '1.5.22', toolNames: new Set(options.tools ?? ['srv__lookup']), takesPictures: true,
    bind: jest.fn((value: AntigravityTurnBinding, cancel: () => void) => { binding = value; cancelTurn = cancel; }),
    prompt: jest.fn((text: string) => {
      prompts.push(text);
      return script({ binding, text, index: prompts.length - 1, cancelled: cancelSignal });
    }),
    cancel: jest.fn(async () => { cancelled(); }),
    release: jest.fn(async () => {}),
    abandon: jest.fn(async () => {}),
  } satisfies AntigravityLease;
  const text: string[] = [];
  const boundaries = jest.fn();
  const turn = new AntigravityAcpTurn({
    lease, account: options.account ?? false, rounds: new AntigravityRounds(options.maxRounds ?? 32),
    tools: new Map(), onText: delta => text.push(delta), onToolBoundary: boundaries,
  });
  return { turn, lease, text, boundaries, prompts, cancelTurn: () => cancelTurn() };
}

const end = (usage = true): PromptResponse => ({ stopReason: 'end_turn', ...(usage ? { usage: recordedUsage } : {}) });
const chunk = (text: string): AgySessionUpdate => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

beforeEach(() => {
  jest.mocked(markAntigravitySignInRequired).mockClear();
  _resetAntigravitySignInForTests();
});

describe('a plain turn', () => {
  test('streams the recorded answer, ignores thoughts and reports the recorded usage once', async () => {
    const { turn, text } = setup(async ({ binding }) => {
      for (const update of recordedUpdates) binding.update(update);
      return end();
    });
    const outcome = await turn.run(frameAntigravityPrompt('Hello'));
    const answer = recordedUpdates.filter(update => update.sessionUpdate === 'agent_message_chunk').map(update => update.content?.text).join('');
    expect(text.join('')).toBe(answer);
    expect(outcome).toEqual({ stopReason: 'end_turn', usage: [recordedUsage], usageComplete: true, cancelledByFlujo: false });
  });

  test('usage maps cached input into the prompt and bounds reasoning by the output', () => {
    expect(mapAntigravityUsage({ inputTokens: 20, outputTokens: 10, cachedReadTokens: 80, cachedWriteTokens: 0, thoughtTokens: 40, totalTokens: 110 })).toEqual({
      prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_tokens_details: { cached_tokens: 80 }, completion_tokens_details: { reasoning_tokens: 10 },
    });
    expect(mapAntigravityUsage({ inputTokens: -1, outputTokens: 1, totalTokens: 0 })).toBeUndefined();
    expect(reportedAntigravityCounters({ inputTokens: 1, outputTokens: 2, totalTokens: 3, cachedReadTokens: null })).toEqual({ inputTokens: 1, outputTokens: 2, totalTokens: 3 });
  });

  test.each([['max_tokens'], ['max_turn_requests']])('%s ends the turn as a length stop', async stopReason => {
    const { turn } = setup(async ({ binding }) => { binding.update(chunk('partial')); return { stopReason: stopReason as PromptResponse['stopReason'] }; });
    await expect(turn.run('x')).resolves.toMatchObject({ stopReason });
  });

  test('a refusal and a cancel FLUJO did not ask for fail the turn', async () => {
    await expect(setup(async () => ({ stopReason: 'refusal' })).turn.run('x')).rejects.toThrow('The Antigravity model refused this request.');
    await expect(setup(async () => ({ stopReason: 'cancelled' })).turn.run('x')).rejects.toMatchObject({ code: 'agy_stopped' });
  });

  test('a prompt agy refuses for a missing sign-in stops further attempts until the person acts', async () => {
    const { turn, lease } = setup(async () => { throw Object.assign(new Error('Authentication required'), { code: -32000 }); }, { account: true });
    await expect(turn.run('x')).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(markAntigravitySignInRequired).toHaveBeenCalledWith(lease.profile);
    // A key profile never signs in: its agy is started again for the next turn.
    const keyed = setup(async () => { throw Object.assign(new Error('Authentication required'), { code: -32000 }); });
    await expect(keyed.turn.run('x')).rejects.toMatchObject({ code: 'agy_stopped' });
    expect(markAntigravitySignInRequired).toHaveBeenCalledTimes(1);
  });

  test('an answer saying the sign-in expired is a missing sign-in too', async () => {
    const { turn, lease } = setup(async ({ binding }) => {
      binding.update(chunk('\n⚠ agent executor error: Error 401, Message: Request had invalid authentication credentials., Status: UNAUTHENTICATED\n'));
      return end();
    }, { account: true });
    await expect(turn.run('x')).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(markAntigravitySignInRequired).toHaveBeenCalledWith(lease.profile);
  });

  test('a Stop before the prompt went out sends nothing to agy', async () => {
    const { turn, lease } = setup(async () => end());
    turn.cancel();
    await expect(turn.run('x')).resolves.toEqual({ stopReason: 'cancelled', usage: [], usageComplete: true, cancelledByFlujo: true });
    expect(lease.prompt).not.toHaveBeenCalled();
    expect(lease.cancel).not.toHaveBeenCalled();
    expect(turn.prompted).toBe(false);
  });

  test('prompts above 32 MiB are refused before sending', async () => {
    const { turn, lease } = setup(async () => end());
    await expect(turn.run('x'.repeat(32 * 1024 * 1024 + 1))).rejects.toThrow('input exceeded its limit');
    expect(lease.prompt).not.toHaveBeenCalled();
  });
});

describe('agent notices', () => {
  test.each(notices.notices.map(text => [text.slice(0, 60), text]))('%s never becomes answer text', async (_label, notice) => {
    const { turn, text } = setup(async ({ binding }) => { binding.update(chunk(notice)); return end(); });
    const error = await turn.run('x').then(() => undefined, (failure: Error & { code?: string }) => failure);
    expect(error?.code).toMatch(/^(api_key_rejected|model_unavailable|quota_exhausted|rate_limited|google_unavailable|network|antigravity_sign_in_suspended)$/);
    expect(text).toEqual([]);
  });

  test('a notice split over chunks is read whole', async () => {
    const { turn } = setup(async ({ binding }) => { binding.update(chunk('\n⚠ agent executor error: generating: Error 400, ')); binding.update(chunk('API_KEY_INVALID\n')); return end(); });
    await expect(turn.run('x')).rejects.toMatchObject({ code: 'api_key_rejected' });
  });
});

describe('tools', () => {
  const updates = (permission.messages as Array<{ direction: string; message: { method?: string; params?: { update?: AgySessionUpdate; toolCall?: Record<string, unknown>; options?: Array<{ optionId: string; kind: string }> } } }>);
  const toolUpdates = updates.filter(entry => entry.message.method === 'session/update').map(entry => entry.message.params!.update!);
  const recordedRequest = updates.find(entry => entry.message.method === 'session/request_permission')!.message.params!;

  test('FLUJO\'s tool as agy recorded it: boundary flushes and the permission is allowed by its kind, not its id', async () => {
    const options = [{ optionId: 'yes-please', kind: 'allow_once' }, { optionId: 'no-thanks', kind: 'reject_once' }];
    let reply: unknown;
    const { turn, boundaries } = setup(async ({ binding }) => {
      binding.update(chunk('Let me check.'));
      for (const update of toolUpdates) binding.update(update);
      reply = await binding.permission({ toolCall: { ...recordedRequest.toolCall as object }, options });
      binding.update(chunk('Done.'));
      return end();
    }, { tools: ['controlled_nonce'] });
    await expect(turn.run('x')).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(reply).toEqual({ outcome: { outcome: 'selected', optionId: 'yes-please' } });
    expect(boundaries).toHaveBeenCalled();
  });

  test('FLUJO\'s tool offered through agy\'s lazy MCP proxy is FLUJO\'s tool; a proxy call to another server is not', () => {
    const exposed = new Set(['srv__lookup']);
    expect(classifyAntigravityTool({ name: 'call_mcp_tool', title: 'MCP Tool srv__lookup', mcpTarget: { server: 'flujo', tool: 'srv__lookup' } }, exposed)).toBe('flujo');
    expect(classifyAntigravityTool({ name: 'call_mcp_tool', title: 'MCP Tool srv__lookup', mcpTarget: { server: 'foreign', tool: 'srv__lookup' } }, exposed)).toBe('foreign');
    expect(classifyAntigravityTool({ name: 'call_mcp_tool', title: 'MCP Tool other', mcpTarget: { server: 'flujo', tool: 'other' } }, exposed)).toBe('foreign');
    expect(classifyAntigravityTool({ name: 'call_mcp_tool' }, exposed)).toBe('foreign');
    expect(classifyAntigravityTool({ name: 'mcp_flujo_srv__lookup', title: 'Run mcp_flujo_srv__lookup' }, exposed)).toBe('flujo');
    expect(classifyAntigravityTool({ name: 'mcp_flujo_srv__other', title: 'Run mcp_flujo_srv__other' }, exposed)).toBe('foreign');
    expect(classifyAntigravityTool({ name: 'mcp_flujo_srv__lookup', title: 'Run read_file' }, exposed)).toBe('foreign');
    expect(classifyAntigravityTool({ name: 'manage_task', title: 'Run manage_task' }, exposed)).toBe('housekeeping');
    expect(classifyAntigravityTool({ title: 'Run list_resources' }, exposed)).toBe('housekeeping');
    expect(classifyAntigravityTool({ name: 'read_file', title: 'Run manage_task' }, exposed)).toBe('foreign');
    expect(classifyAntigravityTool({ name: 'update_steps', title: 'Run update_steps' }, exposed)).toBe('foreign');
    // Housekeeping keeps to the kinds agy reports for it.
    expect(classifyAntigravityTool({ name: 'read_resource', title: 'Resource flujo://x', kind: 'read' }, exposed)).toBe('housekeeping');
    expect(classifyAntigravityTool({ name: 'manage_task', title: 'Run manage_task', kind: 'other' }, exposed)).toBe('housekeeping');
    expect(classifyAntigravityTool({ name: 'manage_task', title: 'Run manage_task', kind: 'execute' }, exposed)).toBe('foreign');
    expect(classifyAntigravityTool({ name: 'read_resource', title: 'Run read_resource', kind: 'edit' }, exposed)).toBe('foreign');
    expect(classifyAntigravityTool({}, exposed)).toBe('foreign');
  });

  test.each([
    ['a native tool event', (binding: AntigravityTurnBinding) => { binding.update({ sessionUpdate: 'tool_call', toolCallId: 't', name: 'read_file', title: 'File x', kind: 'read' }); }],
    ['a native permission request', async (binding: AntigravityTurnBinding) => {
      const reply = await binding.permission({ toolCall: { toolCallId: 't', name: 'run_command', title: 'echo x', kind: 'execute' },
        options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] });
      expect(reply).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
    }],
  ])('%s stops the turn: refused, cancelled and failed as an unbound tool', async (_case, act) => {
    const { turn, lease } = setup(async ({ binding, cancelled }) => {
      await act(binding);
      await cancelled;
      return { stopReason: 'cancelled' };
    });
    await expect(turn.run('x')).rejects.toMatchObject({ code: 'unbound_tool', message: 'Antigravity CLI attempted an unbound native tool.' });
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  test('a permission request without a way to allow it once is cancelled', async () => {
    const { turn } = setup(async ({ binding, cancelled }) => {
      const reply = await binding.permission({ toolCall: { toolCallId: 't', name: 'mcp_flujo_srv__lookup', title: 'Run mcp_flujo_srv__lookup' },
        options: [{ optionId: 'always', kind: 'allow_always' }] });
      expect(reply).toEqual({ outcome: { outcome: 'cancelled' } });
      await cancelled;
      return { stopReason: 'cancelled' };
    });
    await expect(turn.run('x')).rejects.toMatchObject({ code: 'agy_incompatible' });
  });

  test('after a Stop, even FLUJO\'s own tool is refused, and the Stop stays a Stop', async () => {
    let reply: unknown;
    const { turn } = setup(async ({ binding, cancelled }) => {
      await cancelled;
      reply = await binding.permission({ toolCall: { toolCallId: 't', name: 'mcp_flujo_srv__lookup', title: 'Run mcp_flujo_srv__lookup' },
        options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] });
      return { stopReason: 'cancelled' };
    });
    const running = turn.run('x');
    await new Promise(resolve => setImmediate(resolve));
    turn.cancel();
    await expect(running).resolves.toMatchObject({ stopReason: 'cancelled', cancelledByFlujo: true });
    expect(reply).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
  });

  test('a mode change away from default stops the turn', async () => {
    const { turn } = setup(async ({ binding, cancelled }) => {
      binding.update({ sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' });
      await cancelled;
      return { stopReason: 'cancelled' };
    });
    await expect(turn.run('x')).rejects.toMatchObject({ code: 'agy_incompatible' });
  });

  const answerWithCalls = (binding: AntigravityTurnBinding, answer: number, calls: number) => {
    binding.update({ sessionUpdate: 'usage_update' });
    for (let call = 0; call < calls; call++) {
      binding.update({ sessionUpdate: 'tool_call', toolCallId: `a${answer}c${call}`, name: 'manage_task', title: 'Run manage_task' });
      binding.update({ sessionUpdate: 'tool_call_update', toolCallId: `a${answer}c${call}`, status: 'completed' });
    }
  };

  test('one answer is one round, however many tools it calls at once', async () => {
    const { turn } = setup(async ({ binding }) => {
      answerWithCalls(binding, 1, 300);
      answerWithCalls(binding, 2, 300);
      binding.update(chunk('Done.'));
      return end();
    }, { maxRounds: 2 });
    await expect(turn.run('x')).resolves.toMatchObject({ stopReason: 'end_turn' });
  });

  test.each<[string, AgySessionUpdate, boolean]>([
    ['the 0 tokens agy reports when it opens a session', { sessionUpdate: 'usage_update', used: 0 }, false],
    ['agy\'s own notice about a failure', chunk('\n⚠ agent executor error: HTTP 400'), false],
    ['the tokens of an answer', { sessionUpdate: 'usage_update', used: 17 }, true],
    ['answer text', chunk('Hello'), true],
  ])('knows whether the AI answered from %s', async (_name, update, answered) => {
    const { turn } = setup(async ({ binding }) => { binding.update(update); return end(); });
    await turn.run('x').catch(() => {});
    expect(turn.answered).toBe(answered);
  });

  test('a step that used every round ends in words the run loop answers with a closing summary', async () => {
    const { turn } = setup(async ({ binding, cancelled }) => {
      for (let answer = 1; answer <= 3; answer++) answerWithCalls(binding, answer, 1);
      await cancelled;
      return { stopReason: 'cancelled' };
    }, { maxRounds: 2 });
    const error: unknown = await turn.run('x').catch(caught => caught);
    expect(isRuntimeTurnLimit((error as Error).message)).toBe(true);
  });

  test('the first prompt can list FLUJO\'s tools for a model that only sees agy\'s proxy', () => {
    expect(antigravityToolGuide([])).toBe('');
    const guide = antigravityToolGuide([{ name: 'srv__lookup', description: 'Looks up.', inputSchema: undefined }]);
    expect(guide).toContain('call_mcp_tool with ServerName "flujo"');
    expect(guide).toContain('{"name":"srv__lookup","description":"Looks up.","inputSchema":{"type":"object","properties":{}}}');
  });
});

describe('steering, cancel and deadline', () => {
  test('a steer ends the first prompt early; the steer\'s reply carries the whole turn\'s usage, counted once', async () => {
    let releaseFirst!: (value: PromptResponse) => void;
    const results: string[] = [];
    const { turn, prompts } = setup(({ index, binding }) => {
      if (index === 0) {
        binding.update(chunk('Working'));
        return new Promise(resolve => { releaseFirst = resolve; });
      }
      // agy answers the first prompt early, without usage, once the steer arrives.
      releaseFirst({ stopReason: 'end_turn' });
      binding.update(chunk(' changed course'));
      return Promise.resolve(end());
    });
    const running = turn.run('first');
    await new Promise(resolve => setImmediate(resolve));
    expect(turn.open).toBe(true);
    turn.steer(frameAntigravityPrompt('change course'), result => results.push(result));
    const outcome = await running;
    expect(prompts).toHaveLength(2);
    expect(results).toEqual(['accepted']);
    expect(outcome).toEqual({ stopReason: 'end_turn', usage: [recordedUsage], usageComplete: true, cancelledByFlujo: false });
  });

  test('a steer agy refuses is returned for later; one whose sending failed is reported as uncertain', async () => {
    for (const [failure, expected] of [[Object.assign(new Error('busy'), { code: -32602 }), 'rejected'], [new Error('pipe closed'), 'uncertain']] as const) {
      let releaseFirst!: (value: PromptResponse) => void;
      const results: string[] = [];
      const { turn } = setup(({ index }) => {
        if (index === 0) return new Promise(resolve => { releaseFirst = resolve; });
        setTimeout(() => releaseFirst(end()), 5);
        return Promise.reject(failure);
      });
      const running = turn.run('first');
      await new Promise(resolve => setImmediate(resolve));
      turn.steer('second', result => results.push(result));
      await running.catch(() => undefined);
      expect(results).toEqual([expected]);
    }
  });

  test('a cancel answers a waiting steer at once, before agy ends the prompt', async () => {
    let releaseFirst!: (value: PromptResponse) => void;
    let releaseSecond: ((value: PromptResponse) => void) | undefined;
    const results: string[] = [];
    // agy answers both prompts only after the test has checked the steer's answer.
    const { turn } = setup(({ index }) => new Promise(resolve => { if (index === 0) releaseFirst = resolve; else releaseSecond = resolve; }));
    const running = turn.run('first');
    await new Promise(resolve => setImmediate(resolve));
    turn.steer('second', result => results.push(result));
    turn.cancel();
    expect(results).toEqual(['rejected']);
    releaseSecond?.({ stopReason: 'cancelled' });
    releaseFirst({ stopReason: 'cancelled' });
    await expect(running).resolves.toMatchObject({ stopReason: 'cancelled', cancelledByFlujo: true });
    expect(results).toEqual(['rejected']);
  });

  test('FLUJO\'s cancel ends the turn as cancelled with incomplete usage', async () => {
    const { turn, lease } = setup(async ({ binding, cancelled }) => {
      binding.update(chunk('partial'));
      await cancelled;
      return { stopReason: 'cancelled' };
    });
    const running = turn.run('x');
    await new Promise(resolve => setImmediate(resolve));
    turn.cancel();
    await expect(running).resolves.toEqual({ stopReason: 'cancelled', usage: [], usageComplete: false, cancelledByFlujo: true });
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  test('a prompt that does not end after a cancel is abandoned after a grace time', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      const { turn, lease } = setup(() => new Promise(() => {}));
      const running = turn.run('x');
      const failure = running.then(() => undefined, (error: Error) => error);
      await Promise.resolve();
      turn.cancel();
      await jest.advanceTimersByTimeAsync(14_000);
      expect(lease.abandon).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(2_000);
      expect(lease.abandon).toHaveBeenCalledTimes(1);
      await expect(failure).resolves.toMatchObject({ code: 'agy_stopped' });
    } finally {
      jest.useRealTimers();
    }
  });

  test('a long turn is never cut off by a time limit', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      let finish!: () => void;
      const { turn, lease } = setup(({ binding }) => new Promise(resolve => {
        finish = () => { binding.update(chunk('done')); resolve(end()); };
      }));
      const running = turn.run('x');
      await jest.advanceTimersByTimeAsync(60 * 60_000);
      expect(lease.cancel).not.toHaveBeenCalled();
      expect(lease.prompt).toHaveBeenCalledWith(expect.any(String), Infinity, []);
      finish();
      await expect(running).resolves.toMatchObject({ stopReason: 'end_turn', cancelledByFlujo: false });
    } finally {
      jest.useRealTimers();
    }
  });

  test('a reset of the profile can end the running turn', async () => {
    const harness = setup(async ({ cancelled }) => { await cancelled; return { stopReason: 'cancelled' }; });
    const running = harness.turn.run('x');
    await new Promise(resolve => setImmediate(resolve));
    harness.cancelTurn();
    await expect(running).resolves.toMatchObject({ stopReason: 'cancelled', cancelledByFlujo: true });
  });
});
