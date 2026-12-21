import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ModelAdapter } from '@/shared/types/model/provider';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { appendToArchive, type PersistArchiveNode } from '@/backend/execution/flow/context/archive';
import { requestFill, resolveContextBudget } from '@/backend/execution/flow/context/budget';
import type { ContextCheckpoint } from '@/backend/execution/flow/context/checkpoint';
import { buildTurnContext, CONTEXT_CHECKPOINT_ID, type TurnContextDeps } from '@/backend/execution/flow/context/turnContext';

/**
 * A chat that ran for days: 100,000 messages and more than 50 million
 * characters. Every request on every route must fit its limits, the work per
 * request must not grow with the history, and the request prefix must stay the
 * same between folds.
 */
const TURNS = 2_000;
const STEPS_PER_TURN = 24;
const RESULT_CHARS = 1_050;

function history(): FlujoChatMessage[] {
  const messages: FlujoChatMessage[] = [{ id: 'system', role: 'system', content: 'You are a careful long-running agent.', timestamp: 1 }];
  let clock = 1_700_000_000_000;
  for (let turn = 0; turn < TURNS; turn++) {
    messages.push({ id: `u${turn}`, role: 'user', content: turn % 100 === 0
      ? `Rule ${turn}: never deploy on Fridays without asking first.`
      : `Turn ${turn}: look at service ${turn % 37} and fix what is broken.`, timestamp: clock++ });
    for (let step = 0; step < STEPS_PER_TURN; step++) {
      const call = `c${turn}-${step}`;
      messages.push({ id: `a${turn}-${step}`, role: 'assistant', content: '', timestamp: clock++,
        tool_calls: [{ id: call, type: 'function', function: { name: step % 3 ? 'read_file' : 'run_command', arguments: `{"target":"service-${turn}-${step}"}` } }] });
      messages.push({ id: `t${turn}-${step}`, role: 'tool', tool_call_id: call, timestamp: clock++,
        content: `output of ${call}: `.padEnd(RESULT_CHARS, step % 2 ? 'abcdefgh ' : '0123456789\n') });
    }
    messages.push({ id: `r${turn}`, role: 'assistant', content: `Service ${turn % 37} is fixed; ${turn} turns so far.`, timestamp: clock++ });
  }
  return messages;
}

const ROUTES: Array<{ name: string; adapter: ModelAdapter; contextWindow: number; maxTokens: number }> = [
  { name: 'API model, 1M window', adapter: 'openai', contextWindow: 1_000_000, maxTokens: 32_000 },
  { name: 'Antigravity CLI', adapter: 'antigravity-cli', contextWindow: 1_048_576, maxTokens: 65_536 },
  { name: 'Codex CLI', adapter: 'codex-cli', contextWindow: 400_000, maxTokens: 128_000 },
  { name: 'API model, 200k window', adapter: 'anthropic', contextWindow: 200_000, maxTokens: 32_000 },
];

function expectWellFormed(wire: readonly FlujoChatMessage[]) {
  const open = new Set<string>();
  for (const message of wire) {
    if (message.role === 'tool') {
      expect(open.delete(message.tool_call_id)).toBe(true);
    } else if (open.size) {
      throw new Error(`Tool calls ${[...open].join(', ')} have no result before ${message.id}`);
    }
    if (message.role === 'assistant') for (const call of message.tool_calls ?? []) open.add(call.id);
  }
}

function archiveDeps(): TurnContextDeps & { stored: () => number } {
  let entries = 0;
  let nodes = 0;
  const persist: PersistArchiveNode = async (payload, sourceMessageCount) => {
    if (Array.isArray(payload)) entries += payload.length;
    return { resourceUri: `flujo://run/scale/${nodes++}`, sourceMessageCount };
  };
  return {
    archive: async (messages, ranges) => {
      const appended = await appendToArchive(ranges, messages, persist);
      return appended.root ? { uri: appended.root.resourceUri, ranges: appended.ranges } : undefined;
    },
    summarize: async ({ previousSummary, folded }) => `${previousSummary.slice(0, 2_000)}\n${folded.slice(-2_000)}`,
    stored: () => entries,
  };
}

describe('turn-based context at the scale of a chat that runs for days', () => {
  const all = history();
  const characters = all.reduce((sum, message) => sum + String(message.content ?? '').length, 0);

  it('builds a history of 100,000 messages and 50 million characters', () => {
    expect(all.length).toBeGreaterThanOrEqual(100_000);
    expect(characters).toBeGreaterThan(50_000_000);
  });

  it.each(ROUTES)('$name: one request for the whole saved history fits and keeps the newest turn', async route => {
    const budget = resolveContextBudget({ id: `scale-${route.adapter}`, adapter: route.adapter, contextWindow: route.contextWindow }, undefined, route.maxTokens);
    const deps = archiveDeps();
    const started = performance.now();
    const result = await buildTurnContext({ messages: all, budget }, deps);
    const elapsed = performance.now() - started;

    expect(result.rolled).toBe(true);
    expect(requestFill(budget, toApiMessages(result.wire))).toBeLessThanOrEqual(1);
    expect(result.wire.at(-1)).toBe(all.at(-1));
    expect(result.wire.some(message => message.id === `u${TURNS - 1}`)).toBe(true);
    expect(String(result.wire.find(message => message.id === CONTEXT_CHECKPOINT_ID)!.content)).toContain('never deploy on Fridays');
    expectWellFormed(result.wire);
    expect(deps.stored()).toBeGreaterThanOrEqual(result.foldedIds.length);
    expect(elapsed).toBeLessThan(90_000);
  }, 300_000);

  it.each(ROUTES)('$name: a chat growing to 100,000 messages stays within every limit at constant cost', async route => {
    const budget = resolveContextBudget({ id: `grow-${route.adapter}`, adapter: route.adapter, contextWindow: route.contextWindow }, undefined, route.maxTokens);
    const deps = archiveDeps();
    const chunk = 50 * 20;
    let checkpoint: ContextCheckpoint | undefined;
    let previousWire: FlujoChatMessage[] | undefined;
    let folds = 0;
    const timings: number[] = [];
    for (let end = 1 + chunk; end <= all.length; end += chunk) {
      const messages = all.slice(0, end);
      const started = performance.now();
      const result = await buildTurnContext({ messages, budget, previous: checkpoint }, deps);
      timings.push(performance.now() - started);

      expect(result.fillAfter).toBeLessThanOrEqual(1);
      expect(result.wire.at(-1)).toBe(messages.at(-1));
      expectWellFormed(result.wire);
      if (result.rolled) folds++;
      else if (previousWire && checkpoint) {
        const prefix = previousWire.length;
        expect(JSON.stringify(toApiMessages(result.wire.slice(0, prefix)))).toBe(JSON.stringify(toApiMessages(previousWire)));
      }
      checkpoint = result.checkpoint;
      previousWire = result.wire;
    }
    expect(folds).toBeGreaterThan(1);
    expect(checkpoint!.foldedMessages).toBeGreaterThan(all.length / 2);
    const early = Math.max(...timings.slice(10, 30));
    const late = Math.max(...timings.slice(-20));
    expect(late).toBeLessThan(Math.max(early * 3, 1_500));
  }, 600_000);
});
