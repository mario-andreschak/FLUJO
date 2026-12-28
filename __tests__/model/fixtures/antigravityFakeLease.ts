import type { PromptResponse } from '@agentclientprotocol/sdk/unstable';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { AgySessionUpdate } from '@/backend/services/model/adapters/antigravityAcpConnection';
import type { AntigravityLease, AntigravityTurnBinding, OpenAntigravitySessionOptions } from '@/backend/services/model/adapters/antigravityAcpPool';

/** What a scripted prompt sees: the turn's handlers, its text, and whether FLUJO cancelled. */
export interface FakePrompt {
  binding: AntigravityTurnBinding;
  text: string;
  /** Index of this prompt within the lease (steering adds prompts). */
  index: number;
  options: OpenAntigravitySessionOptions;
  cancelled: Promise<void>;
  /** Stream answer text the way agy does. */
  say(text: string): void;
  /** Call one of the session's bridge tools the way agy's MCP client does; the signal aborts when agy lets go of the call. */
  callTool(name: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult>;
}

export const fakeUsage = { inputTokens: 20, outputTokens: 10, thoughtTokens: 4, cachedReadTokens: 80, cachedWriteTokens: 0, totalTokens: 110 };
export const endTurn = (usage = true): PromptResponse => ({ stopReason: 'end_turn', ...(usage ? { usage: fakeUsage } : {}) });

/**
 * A leased ACP session without agy: `script` answers each prompt. Records
 * prompts, cancels and how the lease was released.
 */
export function fakeAntigravityLease(options: OpenAntigravitySessionOptions, script: (prompt: FakePrompt) => Promise<PromptResponse>,
  extra: Partial<Pick<AntigravityLease, 'continued' | 'sessionId' | 'takesPictures'>> = {}) {
  let binding: AntigravityTurnBinding | undefined;
  let cancelled!: () => void;
  const cancelSignal = new Promise<void>(resolve => { cancelled = resolve; });
  const prompts: string[] = [];
  /** The pictures that came with each prompt. */
  const pictures: Array<Parameters<AntigravityLease['prompt']>[2]> = [];
  const releases: boolean[] = [];
  /** One entry per release that told agy's record of a refused request has to stay. */
  const refusals: true[] = [];
  const lease = {
    sessionId: extra.sessionId ?? '0b45fc7f-877f-4ca3-9c11-d6ee04524da8', profile: options.profile, continued: extra.continued ?? false,
    models: undefined, agentVersion: '1.5.22', toolNames: new Set(options.tools.map(tool => tool.name)), takesPictures: extra.takesPictures ?? true,
    bind: (value: AntigravityTurnBinding) => { binding = value; },
    prompt: (text: string, _timeoutMs: number, withIt?: Parameters<AntigravityLease['prompt']>[2]) => {
      prompts.push(text);
      pictures.push(withIt);
      const bound = binding!;
      return script({
        binding: bound, text, index: prompts.length - 1, options, cancelled: cancelSignal,
        say: chunk => bound.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } } satisfies AgySessionUpdate),
        callTool: (name, args = {}, signal) => {
          const handler = bound.tools.get(name);
          if (!handler) throw new Error(`No bridge tool ${name}`);
          bound.update({ sessionUpdate: 'tool_call', toolCallId: `call-${name}-${prompts.length}`, name: `mcp_flujo_${name}`, title: `Run mcp_flujo_${name}`, kind: 'other' });
          return handler(args, undefined, signal);
        },
      });
    },
    cancel: async () => { cancelled(); },
    release: async (keep: boolean, options?: { refused?: boolean }) => { releases.push(keep); if (options?.refused) refusals.push(options.refused); },
    abandon: async () => { releases.push(false); },
  } satisfies AntigravityLease;
  /** The turn's handlers once it bound the lease, so a test can act as agy before the prompt. */
  const bound = () => binding;
  return { lease, prompts, pictures, releases, refusals, bound };
}
