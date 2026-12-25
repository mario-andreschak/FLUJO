import type { EmitFn, NodeRef } from '@/shared/types/execution/events';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { ProcessNodeProperties, SharedState, ToolDefinition } from './types';
import { workspaceCacheKey } from '@/utils/workspace';
import { normalizeUltracodeSetting, ultracodeToolSetName } from '@/shared/types/workflow';

/**
 * FLUJO tool sets registered by code (#1706).
 *
 * A Process step lists the sets it offers by name (`toolSets` on the step).
 * Code registers what a set offers and how its tools run: a helper started with
 * `toolSets` gets them on its own step, so they come back after a restart with
 * the step itself (the code that owns a set registers it again at startup).
 * Both tool loops dispatch every set's tools through {@link executeToolSetTool},
 * so a new set needs no wiring in ProcessNode or the adapters.
 */

export interface ToolSetCallContext {
  conversationId: string;
  nodeId?: string;
  toolCallId?: string;
  signal?: AbortSignal;
  emit?: EmitFn;
  node?: NodeRef;
  /** Asks the person through the conversation's approval card, as for any tool call. */
  approve?: (call: import('./toolApprovalGate').ToolApprovalCall) => Promise<import('@/shared/types/approval').ToolDecision>;
  /** The step's own app tools, for a set that calls them (Ultracode's `tools.<app>.<tool>()`). */
  stepTools?: StepToolsSnapshot;
  /** FLUJO's own tool loop already held this call for the person when approvals are on. */
  approvalHandledByRun?: true;
}

export interface StepToolsSnapshot {
  toolNameMap: Readonly<Record<string, import('./handlers/toolNamespace').DecodedTool>>;
  catalog?: import('./toolLoading/toolLoadingExecutors').StepToolCatalog;
  offeredToolNames?: readonly string[];
}

export interface ToolSetOutcome {
  success: boolean;
  data?: unknown;
  /** The result as the model reads it, when it is text already (a tool of the app that started the run). */
  text?: string;
  /** Pictures and other media of the result; they reach the model as its own input, never as text. */
  media?: ModelMediaPart[];
  error?: string;
}

export interface ToolSetProvider {
  /**
   * The tools this set offers to one conversation's step; names must not clash with other sets.
   * `taken` holds the names the step already offers.
   */
  tools(context: { conversationId: string; nodeId?: string; taken: ReadonlySet<string> }): ToolDefinition[];
  execute(toolName: string, args: Record<string, unknown>, context: ToolSetCallContext): Promise<ToolSetOutcome>;
}

/** Code that adds sets to a step by what it is, not by what it lists (an Ultrateam chat gets the team tools). */
export type StepToolSetResolver = (step: {
  properties: Pick<ProcessNodeProperties, 'toolSets' | 'ultracode'> | undefined;
  state: Pick<SharedState, 'conversationId'> & Partial<Pick<SharedState, 'messages'>>;
  /** The step's Ultracode setting on this turn; "always" lets the AI decide per task. */
  ultracode: ReturnType<typeof normalizeUltracodeSetting>;
}) => string[] | undefined;

interface ToolSetRegistry {
  sets: Map<string, ToolSetProvider>;
  /** What each conversation's current step offers: conversation key -> tool name -> set name. */
  offered: Map<string, Map<string, string>>;
  resolvers?: Set<StepToolSetResolver>;
}

const host = globalThis as typeof globalThis & { __flujoToolSets?: ToolSetRegistry };
const registry: ToolSetRegistry = host.__flujoToolSets ??= { sets: new Map(), offered: new Map() };
const resolvers = (): Set<StepToolSetResolver> => (registry.resolvers ??= new Set());

/** Add sets to steps by a rule. Returns a function that removes exactly this rule. */
export function addStepToolSetResolver(resolver: StepToolSetResolver): () => void {
  resolvers().add(resolver);
  return () => { resolvers().delete(resolver); };
}

const SET_NAME = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,127}$/;

/** Register (or replace) a set. Returns a function that removes exactly this registration. */
export function registerToolSet(name: string, provider: ToolSetProvider): () => void {
  if (!SET_NAME.test(name)) throw new Error(`Tool set names use letters, digits and ":_.-" (got "${name}").`);
  registry.sets.set(name, provider);
  return () => {
    if (registry.sets.get(name) === provider) registry.sets.delete(name);
  };
}

/** The sets a Process step offers on this turn: its own, plus Ultracode's when the step offers workflows. */
export function stepToolSetNames(
  properties: Pick<ProcessNodeProperties, 'toolSets' | 'ultracode'> | undefined,
  state: Pick<SharedState, 'conversationId' | 'ultracodeChat' | 'ultracodeTurn'> & Partial<Pick<SharedState, 'messages'>>,
): string[] | undefined {
  const own = properties?.toolSets?.filter((name) => typeof name === 'string' && SET_NAME.test(name)) ?? [];
  const stepSetting = normalizeUltracodeSetting(properties?.ultracode);
  // `/ultracode on` lets the AI decide per task; "ultracode" in the message asks for one.
  const ultracode = state.ultracodeChat === 'on' ? 'always' : stepSetting === 'off' && state.ultracodeTurn ? 'when-asked' : stepSetting;
  const names = ultracode === 'off' ? own : [...own, ultracodeToolSetName(ultracode)];
  for (const resolve of resolvers()) {
    try { names.push(...(resolve({ properties, state, ultracode }) ?? []).filter((name) => SET_NAME.test(name))); }
    catch { /* a rule that fails adds nothing */ }
  }
  const unique = [...new Set(names)];
  return unique.length ? unique : undefined;
}

export function isToolSetRegistered(name: string): boolean {
  return registry.sets.has(name);
}

/**
 * The tools a step's sets offer now, remembered for dispatch. A set that is
 * not registered (yet) offers nothing; its tools appear on the next turn once
 * its owner registered it again.
 */
export function toolSetToolsFor(
  setNames: readonly string[] | undefined,
  context: { conversationId?: string; nodeId?: string },
  taken: ReadonlySet<string> = new Set(),
): ToolDefinition[] {
  if (!context.conversationId) return [];
  const key = workspaceCacheKey(context.conversationId);
  if (!setNames?.length) {
    registry.offered.delete(key);
    return [];
  }
  const offered = new Map<string, string>();
  const tools: ToolDefinition[] = [];
  for (const setName of setNames) {
    const provider = registry.sets.get(setName);
    if (!provider) continue;
    let listed: ToolDefinition[] = [];
    try {
      listed = provider.tools({ conversationId: context.conversationId, nodeId: context.nodeId, taken: new Set([...taken, ...offered.keys()]) });
    } catch { listed = []; }
    for (const tool of listed) {
      if (taken.has(tool.name) || offered.has(tool.name)) continue;
      offered.set(tool.name, setName);
      tools.push(tool);
    }
  }
  if (offered.size) registry.offered.set(key, offered);
  else registry.offered.delete(key);
  return tools;
}

/** True when the conversation's step offers `toolName` from a registered set. */
export function isToolSetTool(toolName: string, conversationId: string | undefined): boolean {
  if (!conversationId) return false;
  const setName = registry.offered.get(workspaceCacheKey(conversationId))?.get(toolName);
  return Boolean(setName && registry.sets.has(setName));
}

export async function executeToolSetTool(
  toolName: string,
  args: Record<string, unknown>,
  context: ToolSetCallContext,
): Promise<ToolSetOutcome> {
  const setName = registry.offered.get(workspaceCacheKey(context.conversationId))?.get(toolName);
  const provider = setName ? registry.sets.get(setName) : undefined;
  if (!provider) return { success: false, error: `The tool "${toolName}" is not available in this step right now.` };
  try {
    return await provider.execute(toolName, args, context);
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
