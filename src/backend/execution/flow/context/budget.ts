import type OpenAI from 'openai';
import { resolveModelAdapter, type ModelAdapter, type ModelProvider } from '@/shared/types/model/provider';
import { effectiveInputBudget } from '../handlers/contextWindowFit';
import { estimateWireInputTokens } from '../handlers/wireTokenEstimate';
import {
  ANTIGRAVITY_TARGET_INPUT_CHARS,
  estimateAntigravityInputCharacters,
  estimateAntigravityToolGuideCharacters,
} from '@/backend/services/model/adapters/antigravityInputCompaction';
import {
  CODEX_EXEC_TARGET_INPUT_CHARS,
  estimateCodexInputCharacters,
} from '@/backend/services/model/adapters/codexInputCompaction';

/** A model whose catalogue names no window gets a common modern one; a refusal teaches the real one. */
export const UNKNOWN_WINDOW_TOKENS = 200_000;

type WireMessage = OpenAI.ChatCompletionMessageParam;

/** One thing a request must stay under, in the unit its owner counts. */
export interface BudgetLimit {
  name: 'model-window' | 'agy-prompt' | 'codex-turn';
  limit: number;
  /** Exact cost of a whole request. */
  measure(messages: readonly WireMessage[]): number;
}

export interface ContextModel {
  id: string;
  name?: string;
  provider?: ModelProvider;
  adapter?: ModelAdapter;
  contextWindow?: number;
}

/**
 * Every limit one request must respect: the model window, plus the one-prompt
 * cap of a CLI that receives the whole history as one message. A request's
 * fill is its fullest limit, so one allocator serves every route.
 */
export interface ContextBudget {
  limits: BudgetLimit[];
}

export function resolveContextBudget(
  model: ContextModel,
  tools: OpenAI.ChatCompletionFunctionTool[] | undefined,
  maxTokens: number | undefined,
): ContextBudget {
  const wireModel = { provider: model.provider, adapter: model.adapter, name: model.name ?? '' } as Parameters<typeof estimateWireInputTokens>[2];
  const window = effectiveInputBudget(model.id, model.contextWindow ?? UNKNOWN_WINDOW_TOKENS, maxTokens);
  const limits: BudgetLimit[] = [{
    name: 'model-window',
    limit: Math.max(1, window ?? UNKNOWN_WINDOW_TOKENS),
    measure: messages => estimateWireInputTokens(messages, tools, wireModel),
  }];
  const route = resolveModelAdapter(model.provider, model.adapter);
  if (route === 'antigravity-cli') {
    const guide = estimateAntigravityToolGuideCharacters(tools);
    limits.push({
      name: 'agy-prompt',
      limit: ANTIGRAVITY_TARGET_INPUT_CHARS,
      measure: messages => estimateAntigravityInputCharacters(messages, undefined, guide),
    });
  }
  if (route === 'codex-cli') {
    limits.push({
      name: 'codex-turn',
      limit: CODEX_EXEC_TARGET_INPUT_CHARS,
      measure: messages => estimateCodexInputCharacters(messages),
    });
  }
  return { limits };
}

/** Exact fill of a whole request: 1 is full. */
export function requestFill(budget: ContextBudget, messages: readonly WireMessage[]): number {
  return Math.max(...budget.limits.map(limit => limit.measure(messages) / limit.limit));
}

/**
 * Adds message costs one at a time, so a request is measured in time
 * proportional to what it holds, never to the whole history. Each message is
 * measured once; the sum of single-message costs over-counts each request's
 * fixed frame, so it errs on the side of fitting.
 */
export class FillMeter {
  private readonly empty: number[];
  private readonly sums: number[];
  private readonly costs = new WeakMap<object, number[]>();

  constructor(private readonly budget: ContextBudget, frame: readonly WireMessage[] = []) {
    this.empty = budget.limits.map(limit => limit.measure([]));
    this.sums = budget.limits.map(limit => limit.measure(frame));
  }

  /** Per-limit cost of what one chat message becomes on the wire, without the request frame. */
  costOf(key: object, wire: () => readonly WireMessage[]): number[] {
    const cached = this.costs.get(key);
    if (cached) return cached;
    const messages = wire();
    const cost = this.budget.limits.map((limit, index) => Math.max(0, limit.measure(messages) - this.empty[index]));
    this.costs.set(key, cost);
    return cost;
  }

  /** Fill a cost adds on its own. */
  fillOf(cost: readonly number[]): number {
    return fillFromCosts(this.budget, cost);
  }

  add(cost: readonly number[]): this {
    cost.forEach((value, index) => { this.sums[index] += value; });
    return this;
  }

  fill(): number {
    return fillFromCosts(this.budget, this.sums);
  }

  /** A copy that keeps measuring from here. */
  fork(): FillMeter {
    const copy = Object.create(FillMeter.prototype) as FillMeter;
    Object.assign(copy, this, { sums: [...this.sums] });
    return copy;
  }
}

function fillFromCosts(budget: ContextBudget, costs: readonly number[]): number {
  return Math.max(...budget.limits.map((limit, index) => costs[index] / limit.limit));
}

/**
 * How many characters of plain text fit in a share of the budget, using the
 * tightest limit's cost per character for this text.
 */
export function charactersForShare(budget: ContextBudget, share: number, sample: string): number {
  if (share <= 0) return 0;
  const probe = sample.length >= 64 ? sample : sample.padEnd(64, ' ');
  const message: WireMessage = { role: 'assistant', content: probe };
  const perCharacter = Math.max(...budget.limits.map(limit =>
    Math.max(0, limit.measure([message]) - limit.measure([])) / probe.length / limit.limit));
  return perCharacter > 0 ? Math.floor(share / perCharacter) : Number.MAX_SAFE_INTEGER;
}
