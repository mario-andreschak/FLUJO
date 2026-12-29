import { isConversationDurabilityError } from '@/backend/execution/flow/conversationPublicationError';
import { prepareImageInput } from '@/backend/execution/flow/handlers/prepareImageInput';
import { adaptMediaInputsForModel } from '@/backend/services/chatAttachments/modelInput';
import { createHash } from 'node:crypto';
import { applyModelOverrides, isOwnerCredentialBoundModel, type Model } from '@/shared/types/model';
import {
  DEFAULT_FALLBACK_TRIGGERS, validateFallbackPolicy,
  type FallbackTrigger, type ModelRouteReceipt,
} from '@/shared/types/model/fallbackPolicy';
import { normalizeMaxTokens } from '@/shared/types/model';
import { normalizeModelTemperature, resolveModelAdapter, supportsLocalModelAuth } from '@/shared/types/model/provider';
import { usesAntigravitySignIn } from '@/shared/types/model/antigravitySignIn';
import { antigravitySignInSkip } from './antigravitySignIn';
import { isA2AModel } from '@/shared/a2aModels';
import { isFleetModel } from '@/shared/fleetModels';
import { a2aModelRefusal } from './a2aAdapter';
import { fleetModelRefusal } from './fleetAdapter';
import { modelCallerOf } from './modelCaller';
import { loadStoredModels, withKeysWhereNoneIsNeeded } from '../storedModels';
import { workspaceCacheKey } from '@/utils/workspace';
import { resolveAndDecryptApiKey } from '../encryption';
import { parseRetryAfterMs } from '@/backend/execution/flow/retryAfter';
import { isFlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import type { CompletionAdapter, CompletionInput, CompletionResult, LocalToolCall } from './types';
import { executionExtensionSinglePhysicalAttempt, ExecutionExtensionError } from '@/backend/execution/extensions';
import { propertyOf } from '@/shared/utils/records';
import { hostedCustomerModelRefusal } from '@/backend/services/security/hostedCustomer';
import { placeOfModel } from '@/backend/services/sharedValues/places';

const cooldowns = new Map<string, { until: number; reason: FallbackTrigger }>();

/** Read error facts locally; raw messages/bodies never enter route receipts. */
export function fallbackReason(error: unknown): FallbackTrigger | undefined {
  if (isFlowExecutionAuthorityError(error) || isConversationDurabilityError(error)) return undefined;
  const root = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const details = (root.details ?? root.error ?? root) as Record<string, unknown>;
  const status = Number(root.status ?? details?.status ?? details?.statusCode ?? details?.code);
  const signature = `${root.name ?? ''} ${root.code ?? ''} ${details?.code ?? ''} ${root.message ?? ''} ${details?.message ?? ''}`;
  if (/abort|cancel|authority|budget_denied|spending_authority/i.test(signature)) return undefined;
  if (status === 401 || status === 403) return undefined;
  if (status === 429 || /rate[_ -]?limit|usage[_ -]?limit|session[_ -]?limit|insufficient_quota|quota[_ -]?(exceeded|exhausted)|reached your limit/i.test(signature)) return 'rate_limit';
  if (status === 408 || status === 504 || /TimeoutError|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/i.test(signature)) return 'timeout';
  if ((status >= 500 && status <= 599) || /APIConnectionError|connection_error|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|overloaded_error/i.test(signature)) return 'unavailable';
  return undefined;
}

export class FallbackRoutingError extends Error {
  readonly code = 'fallback_exhausted';
  readonly status = 503;
  /** An AI of the list is only busy or away. Without one, nothing changes by waiting. */
  readonly transient: boolean;
  constructor(readonly routing: ModelRouteReceipt) {
    super('No eligible model in the fallback policy completed the request.');
    this.name = 'FallbackRoutingError';
    this.transient = routing.attempts.some(({ outcome }) => outcome === 'failed' || outcome === 'cooldown');
  }
}

export class FallbackAdapter implements CompletionAdapter {
  constructor(private readonly adapterFor: (model: Model) => CompletionAdapter) {}

  createCompletion(input: CompletionInput): Promise<CompletionResult> {
    return this.route(input, false);
  }
  createStreamCompletion(input: CompletionInput): Promise<CompletionResult> {
    return this.route(input, true);
  }

  private async route(input: CompletionInput, stream: boolean): Promise<CompletionResult> {
    await executionExtensionSinglePhysicalAttempt(input.executionExtensionContext, input.model);
    if (input.executionExtensionContext || isOwnerCredentialBoundModel(input.model)) {
      throw new ExecutionExtensionError('execution_model_fallback_forbidden');
    }
    const models = input.policyMembers ?? withKeysWhereNoneIsNeeded((await loadStoredModels()).models);
    const invalid = validateFallbackPolicy(input.model, models, { withDeletedMembers: true });
    if (invalid) throw new Error(invalid);
    const policy = input.model.fallbackPolicy!;
    const routing: ModelRouteReceipt = { policyId: input.model.id, attempts: [] };
    const triggers = policy.triggers ?? DEFAULT_FALLBACK_TRIGGERS;
    const now = Date.now();
    for (const [key, value] of cooldowns) if (value.until <= now) cooldowns.delete(key);

    const members = policy.modelIds.flatMap(id => models.find(item => item.id === id) ?? []);
    if (members.length === 0) throw new Error('Every AI of this fallback policy was deleted. Choose others under AI models.');
    for (const rawMember of members) {
      const id = rawMember.id;
      input.signal?.throwIfAborted();
      const model = applyModelOverrides(rawMember, input.modelOverrides);
      const requiredModalities = new Set<string>();
      for (const message of input.messages) {
        if (!Array.isArray(message.content)) continue;
        for (const part of message.content) {
          if (part.type === 'image_url') requiredModalities.add('image');
          if (part.type === 'input_audio') requiredModalities.add('audio');
        }
      }
      const incompatibleMedia = [...requiredModalities].some(modality =>
        (model.inputModalities?.length && !model.inputModalities.includes(modality)) ||
        (modality === 'image' && model.visionInputCapability === 'unsupported'));
      if ((input.tools?.length && model.supportsTools === false) || incompatibleMedia
          || hostedCustomerModelRefusal(model)) {
        routing.attempts.push({ modelId: id, outcome: 'incompatible' });
        continue;
      }
      // A member on another machine, or an outside agent, is skipped for a caller that may not reach it.
      if ((isFleetModel(model) && fleetModelRefusal(input)) || (isA2AModel(model) && a2aModelRefusal(input))) {
        routing.attempts.push({ modelId: id, outcome: 'incompatible' });
        continue;
      }
      // A member on the computer's Google sign-in is skipped where it may not run now.
      const signInSkip = usesAntigravitySignIn(model) ? await antigravitySignInSkip(modelCallerOf(input)) : undefined;
      if (signInSkip) {
        routing.attempts.push({ modelId: id, outcome: signInSkip });
        continue;
      }
      // A configuration/credential change immediately invalidates stale cooldowns.
      const fingerprint = createHash('sha256').update(JSON.stringify({ model, policy })).digest('hex');
      const cooldownKey = workspaceCacheKey('model-fallback', input.model.id, id, fingerprint);
      const cooldown = cooldowns.get(cooldownKey);
      if (cooldown && cooldown.until > Date.now()) {
        routing.attempts.push({ modelId: id, outcome: 'cooldown', reason: cooldown.reason });
        continue;
      }
      let observable = false;
      const markObservable = () => { observable = true; };
      try {
        await input.beforeModelDispatch?.();
        const memberAdapter = resolveModelAdapter(model.provider, model.adapter);
        const key = await resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model));
        const apiKey = key ?? ((supportsLocalModelAuth(memberAdapter) || isA2AModel(model)) && !model.ApiKey?.trim() ? '' : null);
        if (apiKey === null) throw new Error('Failed to resolve a policy member credential.');
        await input.onRoutingModel?.(model);
        const policyAdapter = resolveModelAdapter(input.model.provider, input.model.adapter);
        let memberMessages = input.messages;
        if (memberAdapter !== 'a2a' && (memberAdapter !== policyAdapter || model.provider !== input.model.provider)) {
          memberMessages = await adaptMediaInputsForModel(memberMessages, model, undefined, undefined, {
            conversationId: input.conversationId,
            nodeId: input.nodeId,
            commitDurableMutation: input.commitDurableMutation,
          });
          if (memberAdapter === 'antigravity-cli' && policyAdapter !== 'antigravity-cli'
              && memberMessages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'))) {
            memberMessages = await prepareImageInput(memberMessages, { model });
          }
        }
        const memberInput: CompletionInput = {
          ...input, model, apiKey, messages: memberMessages, keepTrying: false,
          temperature: input.temperatureOverride ?? normalizeModelTemperature(model.temperature, model.provider, model.adapter, model.name),
          maxTokens: input.maxTokens ?? normalizeMaxTokens(model.maxTokens),
          maxTurns: input.maxTurns ?? model.maxTurns,
          // A native thread belongs to one model; never resume a policy's other member.
          sessionResume: false, codexSession: undefined, onCodexSessionChange: undefined,
          responsesSession: undefined, onResponsesSessionChange: undefined,
          consumeSteeringMessages: input.consumeSteeringMessages
            ? () => { const messages = input.consumeSteeringMessages!(); if (messages.length) markObservable(); return messages; }
            : undefined,
          steering: input.steering ? {
            subscribe: listener => input.steering!.subscribe(listener),
            take: async () => { const delivery = await input.steering!.take(); if (delivery) markObservable(); return delivery; },
          } : undefined,
          onModelDelta: delta => { markObservable(); input.onModelDelta?.(delta); },
          onTranscriptMessage: message => { markObservable(); input.onTranscriptMessage?.(message); },
          onToolProgress: progress => { markObservable(); input.onToolProgress?.(progress); },
          beforeToolDispatch: async toolCallId => {
            await input.beforeToolDispatch?.(toolCallId);
            markObservable();
          },
          requestToolApproval: input.requestToolApproval
            ? async call => { markObservable(); return input.requestToolApproval!(call); }
            : undefined,
          // Once a call has gone to the caller, this member keeps the turn.
          clientToolRelay: input.clientToolRelay ? {
            call: (call, callSignal) => { markObservable(); return input.clientToolRelay!.call(call, callSignal); },
            announce: calls => { markObservable(); input.clientToolRelay!.announce?.(calls); },
          } : undefined,
          localToolExecutors: input.localToolExecutors
            ? Object.fromEntries(Object.entries(input.localToolExecutors).map(([name, executor]) => [
                name, async (args: Record<string, unknown>, call: LocalToolCall) => { markObservable(); return executor(args, call); },
              ]))
            : undefined,
        };
        const adapter = this.adapterFor(model);
        const result = stream && adapter.createStreamCompletion
          ? await adapter.createStreamCompletion(memberInput)
          : await adapter.createCompletion(memberInput);
        input.signal?.throwIfAborted();
        const inBandError = propertyOf(result.completion, 'error');
        if (inBandError) throw inBandError;
        if (!result.completion?.choices?.length) throw new Error('Invalid response from policy member.');
        routing.attempts.push({ modelId: id, outcome: 'completed' });
        routing.selectedModelId = id;
        return { ...result, routing };
      } catch (error) {
        input.signal?.throwIfAborted();
        const reason = fallbackReason(error);
        routing.attempts.push({ modelId: id, outcome: 'failed', ...(reason ? { reason } : {}) });
        if (observable || !reason || !triggers.includes(reason)) throw error;
        const root = error && typeof error === 'object' ? error as { headers?: Headers | Record<string, string> } : {};
        const retryAfter = root.headers instanceof Headers ? root.headers.get('retry-after') : root.headers?.['retry-after'];
        const delay = Math.min(3600_000, Math.max((policy.cooldownSeconds ?? 60) * 1000, parseRetryAfterMs(retryAfter) ?? 0));
        if (delay > 0) {
          if (cooldowns.size >= 1000) cooldowns.delete(cooldowns.keys().next().value!);
          cooldowns.set(cooldownKey, { until: Date.now() + delay, reason });
        }
      }
    }
    throw new FallbackRoutingError(routing);
  }
}
