import type OpenAI from 'openai';
import { workspaceCacheKey } from '@/utils/workspace';
import { isInternalToolName } from './handlers/toolNamespace';

/**
 * The tools of the app that started a run (#1975): a flow used as a model
 * through /v1/messages, /v1/responses or /v1/chat/completions offers them on
 * every Process step, next to the step's own tools. Their calls go back to
 * that app (callerToolWait.ts). This module only knows what is on offer.
 */

export interface CallerToolOffer {
  conversationId: string;
  tools: readonly OpenAI.ChatCompletionFunctionTool[];
  /** Stops the run, when its wait for the app is released. */
  stop: (reason: unknown) => void;
  /** The app can ask later what became of the run, so the run waits for it as long as there is room. */
  lasting: boolean;
  /** The name a step offers a tool under -> the app's own name for it. */
  names: Map<string, string>;
}

const offerHost = globalThis as typeof globalThis & { __flujoCallerToolOffers?: Map<string, CallerToolOffer> };
const offers = offerHost.__flujoCallerToolOffers ??= new Map<string, CallerToolOffer>();

const MAX_TOOL_NAME = 64;
const FLUJO_BY_NAME = /^(handoff|handoff_to_.*)$/;

function isFlujoName(name: string, taken: ReadonlySet<string>): boolean {
  return taken.has(name) || FLUJO_BY_NAME.test(name) || isInternalToolName(name);
}

/**
 * The name a step offers the app's tool under: its own, unless a tool of the
 * step or one of FLUJO's by-name tools has it. Then `app_<name>`, `app2_<name>`
 * and so on, so no tool is ever dropped for a clash.
 */
export function callerToolOfferName(name: string, taken: ReadonlySet<string>): string {
  if (!isFlujoName(name, taken)) return name;
  for (let attempt = 1; ; attempt++) {
    const prefix = attempt === 1 ? 'app_' : `app${attempt}_`;
    const candidate = `${prefix}${name}`.slice(0, MAX_TOOL_NAME);
    if (!isFlujoName(candidate, taken)) return candidate;
  }
}

/** Offer `tools` on the steps of this conversation's run. Returns the withdrawal. */
export function offerCallerTools(
  conversationId: string,
  tools: readonly OpenAI.ChatCompletionFunctionTool[],
  stop: (reason: unknown) => void,
  lasting = false,
): () => void {
  const key = workspaceCacheKey(conversationId);
  const offer: CallerToolOffer = { conversationId, tools, stop, lasting, names: new Map() };
  offers.set(key, offer);
  return () => {
    if (offers.get(key) === offer) offers.delete(key);
  };
}

export function callerToolOffer(conversationId: string | undefined): CallerToolOffer | undefined {
  return conversationId ? offers.get(workspaceCacheKey(conversationId)) : undefined;
}

export function hasCallerTools(conversationId: string | undefined): boolean {
  return Boolean(callerToolOffer(conversationId)?.tools.length);
}

/** True when this conversation's step offers `name` as a tool of the app that started the run. */
export function isCallerToolOffered(name: string, conversationId: string | undefined): boolean {
  return callerToolOffer(conversationId)?.names.has(name) === true;
}
