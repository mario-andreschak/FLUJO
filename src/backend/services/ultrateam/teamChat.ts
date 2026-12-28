import { randomUUID } from 'node:crypto';
import type { ApprovalLevel } from '@/shared/types/approval';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { getConversationModelCapabilities } from '@/shared/types/model/overrides';
import { withListedCapabilities } from '@/shared/types/model/listedCapabilities';
import { getProviderProfile, resolveModelAdapter } from '@/shared/types/model/provider';
import type { NormalizedModel } from '@/shared/types/model';
import { quickChatFlowId, synthesizeQuickChatFlow } from '@/utils/shared/quickChat';
import { saveConversationFile } from '@/backend/execution/flow/conversationFiles';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { modelService } from '@/backend/services/model';
import { runsElsewhere } from '@/shared/a2aModels';
import { buildQuickChatFlow } from '@/backend/services/flow/quickChat';
import { DEFAULT_FLUJO_AGENT_SERVERS, DEFAULT_FLUJO_AGENT_TOOLS } from '@/backend/services/flow/defaultAgent';
import { mcpService } from '@/backend/services/mcp';
import { savedLevel } from '@/backend/execution/flow/approvalSetting';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { makeRoomFor } from '@/backend/execution/flow/conversationTrash';
import { persistConversationSummary } from '@/backend/execution/flow/conversationSummaryStore';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import { whichOne } from '@/shared/apiNames';
import { modelsMeantBy } from '@/shared/types/model/apiName';
import type { UltrateamModelChoice } from '@/shared/types/ultrateam';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { UltrateamActionError } from './teamErrors';

/**
 * Chats and AIs for teams that start without a chat command (#1889): a team
 * started through the API gets a chat of its own, and a member that runs on
 * this machine for a team on another machine hangs its conversations under one
 * chat per team here. Both are Quick Chats with the team's AI.
 */

async function storedModels(): Promise<Model[]> {
  const stored = await modelService.loadModels();
  return stored.map((model) => materializeFallbackPolicy(model, stored));
}

/** How long asking Codex or Antigravity for a model's efforts may take; without an answer the general efforts stay. */
const LISTING_WAIT_MS = 15_000;
/** Their answers are kept this long, so opening a team does not start the program each time. */
const LISTING_KEEP_MS = 10 * 60_000;

const listings = globalThis as typeof globalThis & { __flujoTeamModelListings?: Map<string, { at: number; listed: Promise<NormalizedModel | undefined> }> };

/** What Codex or Antigravity list for a model: they refuse any effort they do not list. */
function listedModel(model: Model): Promise<NormalizedModel | undefined> {
  const cache = (listings.__flujoTeamModelListings ??= new Map());
  const key = JSON.stringify([model.id, model.name, model.adapter]);
  const known = cache.get(key);
  if (known && Date.now() - known.at < LISTING_KEEP_MS) return known.listed;
  const profile = getProviderProfile(model.provider, model.adapter);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listed = Promise.race([
    modelService.fetchProviderModels(model.baseUrl ?? '', model.id, undefined, undefined, profile.id).then((all) => all.find((candidate) => candidate.id === model.name)),
    new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), LISTING_WAIT_MS); }),
  ]).catch(() => undefined).finally(() => clearTimeout(timer));
  cache.set(key, { at: Date.now(), listed });
  void listed.then((answer) => { if (!answer) cache.delete(key); });
  return listed;
}

/** The AIs a member can use here, each with the efforts it takes (narrowed to what Codex and Antigravity list). */
export async function listTeamModelChoices(): Promise<UltrateamModelChoice[]> {
  const models = await storedModels();
  const names = distinctModelNames(models);
  return Promise.all(models
    .filter((model) => model.supportsTools !== false)
    .map(async (model) => {
      const adapter = resolveModelAdapter(model.provider, model.adapter);
      let capabilities = getConversationModelCapabilities(model, models);
      if (!model.fallbackPolicy && (adapter === 'codex-cli' || adapter === 'antigravity-cli')) {
        capabilities = withListedCapabilities(capabilities, adapter, await listedModel(model));
      }
      return {
        id: model.id, name: names.get(model.id) || model.id,
        ...(model.reasoningEffort ? { savedEffort: model.reasoningEffort } : {}),
        efforts: capabilities.effortLevels ?? [],
      };
    }));
}

/**
 * The AI a named model resolves to (id, display name or name), or the first one that can use tools, of this machine
 * when there is one. Work a linked machine started never gets a model of another machine.
 */
export async function resolveTeamModel(ref: string | undefined): Promise<Model | null> {
  const linkedWork = linkedMachineCaller() !== undefined;
  const models = (await storedModels()).filter((model) => model.supportsTools !== false && !(linkedWork && runsElsewhere(model)));
  if (!ref?.trim()) return models.find((model) => !runsElsewhere(model)) ?? models[0] ?? null;
  const meant = modelsMeantBy(ref, models);
  if (meant.length > 1) throw new UltrateamActionError(whichOne(ref, meant), 409);
  return meant[0] ?? null;
}

/**
 * The chat of a team that started without one gets the tools of the built-in FLUJO agent, and its members get the
 * chat's tools: a shell and files, so they can do the work and run it (#1965). A Fleet model brings its machine's own.
 */
async function agentChatFlow(conversationId: string, modelId: string): Promise<Flow | undefined> {
  const [models, configs] = await Promise.all([storedModels(), mcpService.loadServerConfigs()]);
  if (!Array.isArray(configs) || runsElsewhere(models.find((model) => model.id === modelId))) return undefined;
  const servers = DEFAULT_FLUJO_AGENT_SERVERS
    .filter((name) => configs.some((config) => config.name === name && !config.disabled))
    .map((name) => ({ name, enabledTools: [...DEFAULT_FLUJO_AGENT_TOOLS[name]] }));
  return synthesizeQuickChatFlow({ conversationId, modelId, servers }, { models, servers }).flow ?? undefined;
}

/** A one-model chat flow, for a team's chat or a meeting participant. */
export async function modelChatFlow(conversationId: string, modelId: string): Promise<Flow> {
  const built = await buildQuickChatFlow({ conversationId, modelId });
  if (built.success) return built.flow;
  // Without the FLUJO connection the chat still gets the team's AI, only without FLUJO's own discovery tools.
  const plain = synthesizeQuickChatFlow({ conversationId, modelId }, { models: await storedModels(), servers: [] });
  if (!plain.flow) throw new Error(plain.error ?? built.error);
  return plain.flow;
}

/**
 * Creates a chat for a team (a Quick Chat with the given AI); with a `conversationId` that exists, keeps it. With
 * `agentTools` it has the built-in agent's tools; members of another machine's team work with their board tools only.
 */
export async function createTeamChat(options: {
  title: string;
  modelId: string;
  conversationId?: string;
  agentTools?: boolean;
  parentConversationId?: string;
  requireApproval?: ApprovalLevel;
}): Promise<string> {
  const conversationId = options.conversationId ?? randomUUID();
  return withConversationExecutionLock(conversationId, async () => {
    const existing = options.conversationId ? await loadConversationState(conversationId).catch(() => undefined) : undefined;
    if (existing) {
      if (!options.parentConversationId && options.requireApproval === undefined) return conversationId;
      const updated: SharedState = {
        ...existing,
        ...(options.parentConversationId
          ? {
              parentConversationId: options.parentConversationId,
              rootConversationId: options.parentConversationId,
              approvalConversationId: options.parentConversationId,
            }
          : {}),
        ...(options.requireApproval !== undefined ? savedLevel(options.requireApproval, existing) : {}),
      };
      await retryTransientFileOperation(() => saveConversationFile(conversationId, updated), { label: 'ultrateam-chat-save' });
      getConversationStates().set(conversationId, updated);
      await persistConversationSummary(conversationId, updated);
      return conversationId;
    }
    const flow = (options.agentTools ? await agentChatFlow(conversationId, options.modelId) : undefined) ?? await modelChatFlow(conversationId, options.modelId);
    const now = Date.now();
    const base: SharedState = {
      conversationId,
      title: options.title,
      flowId: quickChatFlowId(conversationId),
      flowSnapshot: flow,
      trackingInfo: { executionId: `exec-${conversationId}-${now}`, startTime: now, nodeExecutionTracker: [] },
      messages: [],
      status: undefined,
      createdAt: now,
      updatedAt: now,
      source: 'chat',
      ...(options.parentConversationId
        ? {
            parentConversationId: options.parentConversationId,
            rootConversationId: options.parentConversationId,
            approvalConversationId: options.parentConversationId,
          }
        : {}),
    };
    const state: SharedState = options.requireApproval !== undefined ? { ...base, ...savedLevel(options.requireApproval, base) } : base;
    await makeRoomFor(conversationId);
    await retryTransientFileOperation(() => saveConversationFile(conversationId, state), { label: 'ultrateam-chat-save' });
    await persistConversationSummary(conversationId, state);
    return conversationId;
  });
}
