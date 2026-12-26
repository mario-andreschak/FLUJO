import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ModelContextUsage } from '@/shared/types/model/contextUsage';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import type { ContextBudget } from '@/backend/execution/flow/context/budget';
import { calibrateBudget, MAX_TOKENS_PER_ESTIMATE, runtimeWindow, windowOf } from '@/backend/execution/flow/context/calibration';
import { layerCharacters, sendingLayerCharacters, type ContextCheckpoint } from '@/backend/execution/flow/context/checkpoint';
import { buildTurnContext } from '@/backend/execution/flow/context/turnContext';

let sequence = 0;
const at = () => 1_700_000_000_000 + sequence * 1_000;
const system = (): FlujoChatMessage => ({ id: `system-${++sequence}`, role: 'system', content: 'You are a careful agent.', timestamp: at() });
const user = (content: string): FlujoChatMessage => ({ id: `user-${++sequence}`, role: 'user', content, timestamp: at() });
const reply = (content: string, contextUsage?: ModelContextUsage, processNodeId = 'node-1'): FlujoChatMessage => ({
  id: `reply-${++sequence}`, role: 'assistant', content, timestamp: at(), processNodeId, ...(contextUsage ? { contextUsage } : {}),
});

/** Estimates one token per four characters of the request, like FLUJO's own estimate. */
function tokenBudget(limit: number): ContextBudget {
  return { limits: [{ name: 'model-window', limit, measure: messages => Math.ceil(JSON.stringify(messages).length / 4) }] };
}
const estimate = (budget: ContextBudget, messages: FlujoChatMessage[]) => budget.limits[0].measure(toApiMessages(messages));

/** A chat of number-heavy documents, as in the real Claude check where the provider counted twice the estimate. */
function documents(count: number, chars: number): FlujoChatMessage[] {
  const messages = [system()];
  for (let index = 0; index < count; index++) {
    messages.push(user(`Document ${index}: ${'4471 0392 '.repeat(Math.ceil(chars / 10)).slice(0, chars)}`));
    messages.push(reply(`Marker ${index}`));
  }
  return messages;
}

/** The last reply reports `ratio` times FLUJO's estimate of the request it answered. */
function reportRatio(messages: FlujoChatMessage[], budget: ContextBudget, ratio: number, window?: number): void {
  const last = messages.length - 1;
  messages[last] = {
    ...messages[last],
    contextUsage: { promptTokens: Math.round(estimate(budget, messages.slice(0, last)) * ratio),
      ...(window ? { contextWindow: window, contextWindowSource: 'runtime' as const } : {}) },
  };
}

describe('budget measured in the provider\'s own tokens', () => {
  beforeEach(() => { sequence = 0; });

  it('shrinks the model window by how far the provider\'s count exceeded the estimate', () => {
    const budget = tokenBudget(100_000);
    const messages = documents(4, 2_000);
    reportRatio(messages, budget, 2);

    const calibrated = calibrateBudget(budget, messages, 'node-1');

    expect(calibrated.limits[0].limit).toBeGreaterThanOrEqual(49_900);
    expect(calibrated.limits[0].limit).toBeLessThanOrEqual(50_100);
  });

  it('never grows the budget past the estimate, and caps an implausible ratio', () => {
    const budget = tokenBudget(100_000);
    const generous = documents(4, 2_000);
    reportRatio(generous, budget, 0.5);
    expect(calibrateBudget(budget, generous, 'node-1')).toBe(budget);

    const wild = documents(4, 2_000);
    reportRatio(wild, budget, 50);
    expect(calibrateBudget(budget, wild, 'node-1').limits[0].limit).toBe(Math.floor(100_000 / MAX_TOKENS_PER_ESTIMATE));
  });

  it('only trusts counts from replies of the step being built', () => {
    const budget = tokenBudget(100_000);
    const messages = documents(4, 2_000);
    reportRatio(messages, budget, 3);
    messages[messages.length - 1] = { ...messages[messages.length - 1], processNodeId: 'other-step' };

    expect(calibrateBudget(budget, messages, 'node-1')).toBe(budget);
  });

  it('uses the window the model reported when none is configured, and the smaller one when both are', () => {
    const messages = documents(2, 100);
    expect(runtimeWindow(messages, 'node-1')).toBeUndefined();
    messages[messages.length - 1] = reply('ok', { promptTokens: 1_000, contextWindow: 1_000_000, contextWindowSource: 'runtime' });

    expect(windowOf(undefined, runtimeWindow(messages, 'node-1'))).toBe(1_000_000);
    expect(windowOf(200_000, runtimeWindow(messages, 'node-1'))).toBe(200_000);
    messages[messages.length - 1] = reply('ok', { promptTokens: 1_000, contextWindow: 400_000, contextWindowSource: 'configured' });
    expect(windowOf(undefined, runtimeWindow(messages, 'node-1'))).toBeUndefined();
  });

  it('folds in time when the text runs at twice the estimate, which the estimate alone would miss', async () => {
    const budget = tokenBudget(100_000);
    const messages = documents(30, 8_000);
    const fillByEstimate = estimate(budget, messages) / 100_000;
    expect(fillByEstimate).toBeGreaterThan(0.5);
    expect(fillByEstimate).toBeLessThan(0.75);

    const uncalibrated = await buildTurnContext({ messages: messages.slice(), budget });
    expect(uncalibrated.rolled).toBe(false);

    reportRatio(messages, budget, 2);
    const result = await buildTurnContext({ messages, budget, reportedBy: 'node-1' });

    expect(result.rolled).toBe(true);
    expect(result.fillAfter).toBeLessThanOrEqual(0.75);
    // In the provider's own tokens the request is within three quarters of the window.
    expect(estimate(budget, result.wire) * 2).toBeLessThanOrEqual(75_000);
  });

  it('sends the checkpoint byte for byte the same while the reported ratio moves a little between turns', async () => {
    const budget = tokenBudget(100_000);
    const messages = documents(30, 8_000);
    reportRatio(messages, budget, 2);
    const first = await buildTurnContext({ messages, budget, reportedBy: 'node-1' });
    expect(first.rolled).toBe(true);

    // Each reply reports its count for the request that was actually sent: the folded view.
    let sent = first.wire;
    for (const ratio of [2.1, 1.9, 2.05]) {
      messages.push(reply('Short answer', { promptTokens: Math.round(estimate(budget, sent) * ratio) }));
      messages.push(user('One more short question'));
      const next = await buildTurnContext({ messages, budget, previous: first.checkpoint, reportedBy: 'node-1' });
      expect(next.rolled).toBe(false);
      expect(next.checkpointChanged).toBe(false);
      expect(JSON.stringify(toApiMessages(next.wire.slice(0, 3)))).toBe(JSON.stringify(toApiMessages(first.wire.slice(0, 3))));
      sent = next.wire;
    }
  });

  it('redraws the checkpoint smaller once the budget shrinks by more than a fifth', () => {
    const checkpoint = { summary: 'Work so far. '.repeat(200), turns: ['- turn 1: read the config'] } as ContextCheckpoint;
    const fixed = layerCharacters(checkpoint, tokenBudget(100_000));
    const saved = { ...checkpoint, layerChars: fixed };

    expect(sendingLayerCharacters(saved, tokenBudget(90_000))).toBe(fixed);
    const shrunk = sendingLayerCharacters(saved, tokenBudget(50_000));
    expect(shrunk.summary).toBeLessThan(fixed.summary * 0.8);
  });
});
