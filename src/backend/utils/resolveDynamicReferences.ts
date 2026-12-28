import path from 'path';
import { promises as fs } from 'fs';
import { flowService } from '@/backend/services/flow';
import { withoutUnreadable } from '@/backend/services/flow/agentNotReadable';
import { modelService } from '@/backend/services/model';
import type { Model } from '@/shared/types/model';
import { mcpService } from '@/backend/services/mcp';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { ToolReferenceContext } from '@/backend/execution/flow/types';
import { findPromptRefs, parseDynamicReference, type DynamicReference } from '@/utils/shared/promptRefs';
import { resolveGlobalVars, resolveNonSecretGlobalVars } from './resolveGlobalVars';
import { goesToApp } from '@/backend/services/mcp/valueForServer';
import { SharedValueWaitsError } from '@/backend/services/sharedValues/agreedPlaces';
import { mayLookAt } from '@/backend/services/projects/ownFolders';

interface ReferenceEntity {
  id?: unknown;
  name?: unknown;
  created?: unknown;
  updated?: unknown;
}

async function fileEntity(target: string): Promise<ReferenceEntity> {
  let created: number | undefined;
  let updated: number | undefined;
  try {
    if (await mayLookAt(target)) ({ birthtimeMs: created, mtimeMs: updated } = await fs.stat(target));
  } catch {
    // The selected path can legitimately disappear between authoring and run.
  }
  return { id: target, name: path.basename(target) || target, created, updated };
}

async function entityForReference(
  ref: DynamicReference,
  context: ToolReferenceContext,
  admittedModel?: Model,
): Promise<ReferenceEntity> {
  if (ref.kind === 'time') {
    const now = new Date();
    return { id: now.toTimeString().slice(0, 8), name: now.toTimeString().slice(0, 8), created: now.getTime(), updated: now.getTime() };
  }
  if (ref.kind === 'date') {
    const now = new Date();
    const value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    return { id: value, name: value, created: now.getTime(), updated: now.getTime() };
  }
  if (ref.kind === 'folder' || ref.kind === 'file') {
    if (ref.target) return fileEntity(ref.target);
    if (ref.kind === 'folder' && context.flowId) {
      const flow = await flowService.getFlow(context.flowId).catch(withoutUnreadable);
      if (flow?.folder) {
        return {
          id: flow.folder,
          name: flow.folder,
          created: flow.createdAt,
          updated: flow.updatedAt,
        };
      }
    }
    return {};
  }
  if (ref.kind === 'conversation') {
    const id = ref.target || context.conversationId;
    if (!id) return {};
    const state = await loadConversationState(id);
    return {
      id,
      name: state?.title,
      created: state?.createdAt,
      updated: state?.updatedAt,
    };
  }
  if (ref.kind === 'flows') {
    const id = ref.target || context.flowId;
    if (!id) return {};
    const flow = await flowService.getFlow(id).catch(withoutUnreadable);
    return { id, name: flow?.name, created: flow?.createdAt, updated: flow?.updatedAt };
  }
  if (ref.kind === 'node') {
    const id = ref.target || context.nodeId;
    if (!id) return {};
    const flow = context.flowId ? await flowService.getFlow(context.flowId).catch(withoutUnreadable) : null;
    const node = flow?.nodes.find((candidate) => candidate.id === id);
    return {
      id,
      name: node?.data?.label || node?.data?.properties?.name,
      created: (node?.data?.properties as Record<string, unknown> | undefined)?.createdAt,
      updated: (node?.data?.properties as Record<string, unknown> | undefined)?.updatedAt,
    };
  }
  if (ref.kind === 'model') {
    const id = ref.target || context.modelId;
    if (!id) return {};
    const model = admittedModel?.id === id ? admittedModel : await modelService.getModel(id);
    const record = model as (typeof model & { createdAt?: number; updatedAt?: number });
    return {
      id,
      name: model?.displayName || model?.name,
      created: record?.createdAt,
      updated: record?.updatedAt,
    };
  }
  const id = ref.target || context.appId;
  if (!id) return {};
  if (ref.target && isUiAppUri(ref.target)) {
    return { id: ref.target, name: readableAppName(ref.target) };
  }
  const configs = await mcpService.loadServerConfigs();
  const config = Array.isArray(configs) ? configs.find((candidate) => candidate.name === id) : undefined;
  const record = config as (typeof config & { createdAt?: number; updatedAt?: number });
  return { id, name: config?.name || id, created: record?.createdAt, updated: record?.updatedAt };
}

function isUiAppUri(value: string): boolean {
  return value.toLocaleLowerCase().startsWith('ui://');
}

function readableAppName(uri: string): string {
  const tail = uri.replace(/^ui:\/\//i, '').split('/').filter(Boolean).at(-1);
  if (!tail) return uri;
  try {
    return decodeURIComponent(tail).replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  } catch {
    return tail.replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
}

async function resolveString(text: string, context: ToolReferenceContext, admittedModel?: Model): Promise<unknown> {
  const matches = findPromptRefs(text).filter((match) => match.kind === 'mention');
  if (matches.length === 0) return text;

  const resolved = await Promise.all(matches.map(async (match) => {
    const ref = parseDynamicReference(match.fullMatch);
    if (!ref) return { match, value: match.fullMatch as unknown };
    const entity = await entityForReference(ref, context, admittedModel);
    // An unavailable current-context value must not silently erase a command.
    return { match, value: entity[ref.field] ?? (ref.fullMatch.startsWith('@current.') ? ref.fullMatch : '') };
  }));

  if (resolved.length === 1 && resolved[0].match.index === 0 && resolved[0].match.fullMatch.length === text.length) {
    return resolved[0].value;
  }

  let output = '';
  let cursor = 0;
  for (const item of resolved) {
    output += text.slice(cursor, item.match.index) + String(item.value ?? '');
    cursor = item.match.index + item.match.fullMatch.length;
  }
  return output + text.slice(cursor);
}

async function resolveRecursive(value: unknown, context: ToolReferenceContext, admittedModel?: Model): Promise<unknown> {
  if (typeof value === 'string') return resolveString(value, context, admittedModel);
  if (Array.isArray(value)) return Promise.all(value.map((item) => resolveRecursive(item, context, admittedModel)));
  if (value && typeof value === 'object') {
    const output = new Map<string, unknown>();
    for (const [key, item] of Object.entries(value)) output.set(key, await resolveRecursive(item, context, admittedModel));
    // JSON keys are data, including __proto__; do not invoke inherited setters.
    return Object.fromEntries(output);
  }
  return value;
}

/** Resolve dynamic @ refs while keeping secret globals out of model-visible prompts. */
export async function resolvePromptDynamicReferences(
  value: unknown,
  context: ToolReferenceContext,
  admittedModel?: Model,
): Promise<unknown> {
  return resolveNonSecretGlobalVars(await resolveRecursive(value, context, admittedModel));
}

/**
 * Resolve fixed tool arguments, including secret globals, immediately before dispatch. A secret one that waits for a
 * yes stays a reference: the call itself then answers why.
 */
export async function resolvePresetArguments(
  presetArgs: Record<string, unknown> | undefined,
  context: ToolReferenceContext | undefined,
): Promise<Record<string, unknown>> {
  if (!presetArgs || Object.keys(presetArgs).length === 0) return {};
  const dynamic = await resolveRecursive(presetArgs, context ?? {});
  const resolved = await resolveGlobalVars(dynamic, context?.appId ? await goesToApp(context.appId) : 'no-secrets').catch((error: unknown) => {
    if (error instanceof SharedValueWaitsError) return resolveNonSecretGlobalVars(dynamic);
    throw error;
  });
  return resolved as Record<string, unknown>;
}

/** Presets are authoritative: model-provided values can never override them. */
export async function applyPresetArguments(
  args: Record<string, unknown>,
  presetArgs: Record<string, unknown> | undefined,
  context: ToolReferenceContext | undefined,
): Promise<Record<string, unknown>> {
  return { ...args, ...await resolvePresetArguments(presetArgs, context) };
}
