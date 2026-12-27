import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  CreateMessageRequestSchema,
  CreateMessageResult,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js';
import OpenAI from 'openai';
import { createLogger } from '@/utils/logger';
import { MCPServerConfig, MCPSamplingPolicy } from '@/shared/types/mcp';
import { modelService } from '@/backend/services/model';
import { getCompletionAdapter } from '@/backend/services/model/adapters';
import { callerMayUseModel, outsideAppModelRefusal } from '@/backend/services/model/callers';
import { normalizeMaxTokens } from '@/shared/types/model';
import { resolveModelAdapter, supportsLocalModelAuth, getModelConfigurationCapabilities } from '@/shared/types/model/provider';

import { registerTaskInputHandler, assertTaskInputCurrent, type TaskInputOptions } from './taskInputHandlers';
import { placeOfModel } from '@/backend/services/sharedValues/places';

const log = createLogger('backend/services/mcp/sampling');

const DEFAULT_MAX_CALLS_PER_MINUTE = 10;
const DEFAULT_TEMPERATURE = 0.7;

function policyOf(config: MCPServerConfig): MCPSamplingPolicy | undefined {
  return (config as { sampling?: MCPSamplingPolicy }).sampling;
}

/** Sampling is active only when explicitly enabled AND a model is pinned. */
export function samplingEnabled(config: MCPServerConfig): boolean {
  const p = policyOf(config);
  return !!(p?.enabled && p.modelId);
}

/**
 * Stable key of the sampling policy, used (with the roots key) to rebuild the client when
 * the policy changes — the sampling capability is negotiated at connect time.
 */
export function samplingConfigKey(config: MCPServerConfig): string {
  const p = policyOf(config);
  if (!p?.enabled) return '';
  return JSON.stringify({ m: p.modelId, t: p.maxTokens, r: p.maxCallsPerMinute });
}

/**
 * Convert an MCP sampling request (SDK shape) into OpenAI chat messages. The optional
 * systemPrompt becomes a system message. Non-text content (image/audio) is replaced with a
 * placeholder — v1 routes through the text completion path only.
 *
 * NOTE: these messages are UNTRUSTED — they come from the MCP server, not the user. They
 * are passed as plain data to the model on FLUJO's key; they get no special privileges.
 */
function toOpenAiMessages(params: {
  systemPrompt?: string;
  messages?: Array<{ role: 'user' | 'assistant'; content: unknown }>;
}): OpenAI.ChatCompletionMessageParam[] {
  const out: OpenAI.ChatCompletionMessageParam[] = [];
  if (params.systemPrompt) {
    out.push({ role: 'system', content: params.systemPrompt });
  }
  for (const m of params.messages || []) {
    const content = m.content as { type?: string; text?: string };
    const text =
      content?.type === 'text' && typeof content.text === 'string'
        ? content.text
        : `[unsupported ${content?.type || 'non-text'} content omitted]`;
    out.push({ role: m.role, content: text });
  }
  return out;
}

/**
 * Register the `sampling/createMessage` handler so a trusted server can ask FLUJO to run an
 * LLM call (server -> client). Routes through the same completion-adapter seam as the rest
 * of FLUJO, using the model pinned in the server's sampling policy. The spec's per-call
 * human approval is replaced by this design-time trust policy (see MCPSamplingPolicy).
 *
 * Guards: a rolling 60s rate limit (runaway-loop protection) and a pinned model (we ignore
 * the request's modelPreferences in v1 for predictable cost/trust). Only call this when
 * samplingEnabled(config) is true — registering requires the client to declare the
 * sampling capability.
 */
export function registerSamplingHandler(client: Client, config: MCPServerConfig): void {
  const handler = createSamplingHandler(config);
  registerTaskInputHandler(client, 'sampling/createMessage', handler);
  client.setRequestHandler(CreateMessageRequestSchema, handler);
}

/**
 * The `sampling/createMessage` handler body, shared by the v1 registration
 * above and the v2 client (negotiatingClient.ts). Each created handler carries
 * its own rolling-window rate-limit state, matching the per-client lifetime
 * the state had when it lived inside registerSamplingHandler.
 */
export function createSamplingHandler(
  config: MCPServerConfig
): (request: { params?: unknown }, options?: TaskInputOptions) => Promise<CreateMessageResult> {
  // Timestamps of recent sampling calls, for the rolling-window rate limit.
  const recentCalls: number[] = [];

  return async (request, options = {}): Promise<CreateMessageResult> => {
    await assertTaskInputCurrent(options);
    const policy = policyOf(config);
    if (!policy?.enabled || !policy.modelId) {
      throw new McpError(ErrorCode.InvalidRequest, 'Sampling is not enabled for this server');
    }

    // Rolling-window rate limit.
    const limit = policy.maxCallsPerMinute ?? DEFAULT_MAX_CALLS_PER_MINUTE;
    const now = Date.now();
    const windowStart = now - 60_000;
    while (recentCalls.length > 0 && recentCalls[0] < windowStart) recentCalls.shift();
    if (recentCalls.length >= limit) {
      log.warn(`Sampling rate limit (${limit}/min) hit for ${config.name}`);
      throw new McpError(ErrorCode.InvalidRequest, `Sampling rate limit of ${limit}/min exceeded`);
    }
    recentCalls.push(now);

    const model = await modelService.getModel(policy.modelId);
    await assertTaskInputCurrent(options);
    if (!model) {
      throw new McpError(ErrorCode.InternalError, `Sampling model not found: ${policy.modelId}`);
    }
    if (model.ownerCredentialBinding !== undefined) {
      throw new McpError(ErrorCode.InvalidRequest, 'Owner-bound models require an authorized model-step transport.');
    }
    const noOutputLimit = () => new McpError(ErrorCode.InvalidRequest, 'Sampling requires a model that supports an output-token limit');
    if (model.fallbackPolicy) throw noOutputLimit();
    // The asking MCP server is another app; it never runs on the computer's
    // Antigravity sign-in or on another machine of the fleet. Sampling runs no policy, so no members are needed.
    if (!callerMayUseModel('outside-app', model, [])) {
      const refusal = outsideAppModelRefusal(model, []);
      throw new McpError(ErrorCode.InvalidRequest, refusal.message, { code: refusal.code });
    }
    if (!getModelConfigurationCapabilities(model.provider, model.adapter, model.name).maxOutputTokens) throw noOutputLimit();
    const resolvedKey = await modelService.resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model));
    await assertTaskInputCurrent(options);
    const apiKey = resolvedKey || (model.fallbackPolicy || (supportsLocalModelAuth(resolveModelAdapter(model.provider, model.adapter)) && !model.ApiKey?.trim()) ? '' : null);
    if (apiKey === null) {
      throw new McpError(ErrorCode.InternalError, 'Could not resolve the sampling model API key');
    }

    const params = request.params as {
      systemPrompt?: string;
      temperature?: number;
      maxTokens?: number;
      messages?: Array<{ role: 'user' | 'assistant'; content: unknown }>;
    };
    if (!Number.isSafeInteger(params?.maxTokens) || params.maxTokens! <= 0) {
      throw new McpError(ErrorCode.InvalidParams, 'Sampling maxTokens must be a positive integer');
    }
    const messages = toOpenAiMessages(params);
    const temperature = typeof params.temperature === 'number' ? params.temperature : DEFAULT_TEMPERATURE;

    log.info(`Sampling for ${config.name} via model ${model.name} (${messages.length} messages)`);
    const adapter = getCompletionAdapter(model);
    const caps = [params.maxTokens!, normalizeMaxTokens(policy.maxTokens), normalizeMaxTokens(model.maxTokens)]
      .filter((cap): cap is number => cap !== undefined);
    const maxTokens = Math.min(...caps);
    await assertTaskInputCurrent(options);
    const { completion } = await adapter.createCompletion({ caller: 'outside-app', model, apiKey, messages, temperature, temperatureOverride: temperature, maxTokens, signal: options.signal });
    await assertTaskInputCurrent(options);

    const raw = completion.choices?.[0]?.message?.content;
    const text = typeof raw === 'string' ? raw : '';
    return {
      role: 'assistant',
      content: { type: 'text', text },
      model: model.name,
      stopReason: completion.choices?.[0]?.finish_reason === 'length' ? 'maxTokens' : 'endTurn',
    };
  };
}
