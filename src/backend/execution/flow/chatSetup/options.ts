import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import {
  getConversationModelCapabilities,
  sanitizeConversationModelOverrides,
  validateConversationModelOverrides,
  type ConversationModelOverrides,
} from '@/shared/types/model/overrides';
import { ChatSetupError } from './types';

type Options = NonNullable<ChatSetup['options']>;

export const orNone = <T extends object>(value: T): T | undefined => Object.keys(value).length > 0 ? value : undefined;

/** How hard an AI thinks has one name for the person and two for the AIs. */
export function overridesOf(options: Options | undefined, model: Model, models: Model[]): ConversationModelOverrides | undefined {
  const { effort, speed, temperature, maxTokens } = options ?? {};
  const levels = effort === undefined ? undefined : getConversationModelCapabilities(model, models);
  const isThinkingLevel = !levels?.effortLevels?.includes(effort!)
    && (levels?.thinkingLevels as string[] | undefined)?.includes(effort!);
  const checked = validateConversationModelOverrides({
    ...(effort === undefined ? {} : isThinkingLevel ? { thinkingLevel: effort } : { reasoningEffort: effort }),
    ...(speed === undefined ? {} : { serviceTier: speed }),
    ...(temperature === undefined ? {} : { temperature }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
  });
  if (!checked.ok) throw new ChatSetupError(checked.error, 400);
  return sanitizeConversationModelOverrides(checked.value, model);
}

/** An agent asks nobody how its AIs work, so what was chosen becomes what its steps set for them. */
export const withOptions = (agent: Flow, overrides: ConversationModelOverrides | undefined): Flow => ({
  ...agent,
  nodes: agent.nodes.map(node => node.type === 'process'
    ? { ...node, data: { ...node.data, properties: { ...node.data.properties, ...overrides } } }
    : node),
});

export function optionsOf(overrides: ConversationModelOverrides | undefined, { startAt, alone }: Pick<Options, 'startAt' | 'alone'> = {}): Options | undefined {
  const { reasoningEffort, thinkingLevel, serviceTier, temperature, maxTokens } = overrides ?? {};
  const effort = reasoningEffort ?? thinkingLevel;
  return orNone({
    ...(effort === undefined ? {} : { effort }),
    ...(serviceTier === undefined ? {} : { speed: serviceTier }),
    ...(temperature === undefined ? {} : { temperature }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(startAt === undefined ? {} : { startAt }),
    ...(alone ? { alone } : {}),
  });
}
