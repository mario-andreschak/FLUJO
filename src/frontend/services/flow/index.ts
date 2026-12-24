'use client';

import { v4 as uuidv4 } from 'uuid';
import { Flow, FlowNode, HistoryEntry } from '@/shared/types/flow';
import type { FlowLabelsChange } from '@/shared/types/flow/flowLabels';
import { Edge } from '@xyflow/react';
import { createLogger } from '@/utils/logger';
import { baseRevisionHeaders, editConflictFrom, flowRevision, type EditConflict } from '@/frontend/services/sharedItems';
import type {
  FlowPlausibilityResult,
  StepAgentSuggestion,
  StepAgentSuggestionResult,
  StepPromptImprovementResult,
  StepToolSuggestion,
  StepToolSuggestionResult,
} from '@/shared/types/flow/assistance';
import {
  FLOW_IN_USE_CODE,
  type FlowDeletePlan,
  type FlowDeleteSummary,
  type FlowInUseResponse,
  type FlowUsage,
} from '@/shared/types/flow/flowUsage';

// Create a logger instance for this file
const log = createLogger('frontend/services/flow/index');

/** Summary of one archived flow version (list view). Mirrors the backend DTO. */
export interface FlowVersionSummary {
  versionId: string;
  savedAt: number;
  name: string;
  nodeCount: number;
  edgeCount: number;
}

/** One archived flow version with its full definition. */
export interface FlowVersionRecord {
  versionId: string;
  flowId: string;
  savedAt: number;
  flow: Flow;
}

export type ConvertProcessToSubflowResult =
  | { success: true; parentFlow: Flow; childFlow: Flow }
  | { success: false; error: string };

export interface CreateModelAgentSelection {
  creationId: string;
  modelId: string;
  name: string;
  servers: Array<{ name: string; enabledTools?: string[] }>;
  systemPrompt?: string;
}

export interface CreatedModelAgent {
  flowId: string;
  name: string;
}

export interface FlowDeleteResult {
  success: boolean;
  error?: string;
  usage?: FlowUsage;
  usageChanged?: boolean;
  summary?: FlowDeleteSummary;
  trashId?: string;
  counts?: {
    runningCopies: number;
    needsReplacement: number;
    automations: number;
    flows: number;
  };
}

/**
 * FlowService class provides a client-side API for UI components
 * This service makes API calls to the server-side API layer
 */
class FlowService {
  private flowsCache: Flow[] | null = null;

  /**
   * Load all flows
   */
  async loadFlows(options: { refresh?: boolean } = {}): Promise<Flow[]> {
    log.debug('loadFlows: Entering method');
    try {
      // Try to use cache first
      if (this.flowsCache && !options.refresh) {
        log.debug('loadFlows: Using cached flows', { count: this.flowsCache.length });
        return this.flowsCache;
      }

      // Call the API to list flows
      const response = await fetch('/api/flow');

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to load flows');
      }

      const flows = (await response.json()) as Flow[];
      log.debug('loadFlows: Loaded flows from API', { count: flows.length });
      this.flowsCache = flows;
      return flows;
    } catch (error) {
      log.warn('loadFlows: Failed to load flows:', error);
      return [];
    }
  }

  async suggestToolsForStep(payload: {
    flow: Flow;
    relatedFlows?: Flow[];
    nodeId: string;
    modelId: string;
    goal?: string;
    feedback?: string[];
    previousSuggestion?: StepToolSuggestionResult;
  }): Promise<StepToolSuggestionResult> {
    const response = await fetch('/api/flow/assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'suggest-tools', ...payload }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not suggest connected tools.');
    return data as StepToolSuggestionResult;
  }

  async generateNameForFlow(payload: {
    flow: Flow;
    modelId: string;
    existingNames?: string[];
  }): Promise<{ name: string }> {
    const response = await fetch('/api/flow/assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate-name', ...payload }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || typeof data?.name !== 'string') {
      throw new Error(data?.error || 'Could not generate a workflow name.');
    }
    return { name: data.name };
  }

  async applyToolsToStep(payload: {
    flow: Flow;
    nodeId: string;
    selections: StepToolSuggestion[];
    proposedPrompt?: string;
  }): Promise<Flow> {
    const response = await fetch('/api/flow/assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'apply-tools', ...payload }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not connect the approved tools.');
    return data.flow as Flow;
  }

  async suggestAgentsForStep(payload: {
    flow: Flow;
    nodeId: string;
    modelId: string;
    goal?: string;
  }): Promise<StepAgentSuggestionResult> {
    const response = await fetch('/api/flow/assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'suggest-agents', ...payload }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not suggest connected agents.');
    return data as StepAgentSuggestionResult;
  }

  async applyAgentsToStep(payload: {
    flow: Flow;
    nodeId: string;
    selections: StepAgentSuggestion[];
  }): Promise<Flow> {
    const response = await fetch('/api/flow/assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'apply-agents', ...payload }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not connect the approved agents.');
    return data.flow as Flow;
  }

  async improvePromptForStep(payload: {
    flow: Flow;
    relatedFlows?: Flow[];
    nodeId: string;
    modelId: string;
    draftPrompt?: string;
  }): Promise<StepPromptImprovementResult> {
    const response = await fetch('/api/flow/assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'improve-prompt', ...payload }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not improve this prompt.');
    return data as StepPromptImprovementResult;
  }

  async checkPlausibility(payload: {
    flow: Flow;
    relatedFlows?: Flow[];
    modelId?: string;
    intendedContext?: 'chat' | 'headless';
  }): Promise<FlowPlausibilityResult> {
    const response = await fetch('/api/flow/assist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'check-plausibility', ...payload }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not check flow plausibility.');
    return data as FlowPlausibilityResult;
  }

  /**
   * Get a specific flow by ID
   */
  async getFlow(flowId: string): Promise<Flow | null> {
    log.debug('getFlow: Entering method', { flowId });
    try {
      // Try to use cache first
      if (this.flowsCache) {
        const cachedFlow = this.flowsCache.find(flow => flow.id === flowId);
        if (cachedFlow) {
          log.debug('getFlow: Using cached flow', { flowId });
          return cachedFlow;
        }
      }

      // Call the API to get the flow
      const response = await fetch(`/api/flow/${encodeURIComponent(flowId)}`);

      if (!response.ok) {
        if (response.status === 404) {
          log.debug(`getFlow: Flow ${flowId} not found`);
          return null;
        }

        const errorData = await response.json();
        throw new Error(errorData.error || `Failed to get flow: ${flowId}`);
      }

      const flow = (await response.json()) as Flow;
      log.debug('getFlow: Retrieved flow from API', { flowId });
      return flow;
    } catch (error) {
      log.warn(`getFlow: Failed to get flow ${flowId}:`, error);
      return null;
    }
  }

  /**
   * Create and persist an agent from a model + connected-app selection. The
   * browser sends intent only; graph synthesis and validation stay backend-owned.
   */
  async createModelAgent(selection: CreateModelAgentSelection): Promise<CreatedModelAgent> {
    const response = await fetch('/api/flow/model-agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(selection),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || typeof data?.flowId !== 'string' || typeof data?.name !== 'string') {
      throw new Error(data?.error || 'Could not create the agent.');
    }
    // The endpoint persisted a new flow outside the generic addFlow path.
    // Invalidate the list cache so /flows loads the saved record after navigation.
    this.flowsCache = null;
    return { flowId: data.flowId, name: data.name };
  }

  /**
   * Create a new flow (POST /api/flow). Use updateFlow for an existing flow.
   */
  async addFlow(flow: Flow): Promise<{ success: boolean; error?: string }> {
    log.debug('addFlow: Entering method', {
      flowId: flow.id,
      flowName: flow.name,
      nodeCount: flow.nodes.length,
      edgeCount: flow.edges.length
    });

    try {
      const response = await fetch('/api/flow', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(flow)
      });

      if (!response.ok) {
        const errorData = await response.json();
        return {
          success: false,
          error: errorData.error || 'Failed to add flow'
        };
      }

      const savedFlow = (await response.json()) as Flow;
      if (typeof savedFlow.updatedAt === 'number') flow.updatedAt = savedFlow.updatedAt;
      if (typeof savedFlow.createdAt === 'number') flow.createdAt = savedFlow.createdAt;

      // Update cache
      if (this.flowsCache) {
        this.flowsCache.push(savedFlow);
      }

      log.debug('addFlow: Flow added successfully', { flowId: flow.id });
      return { success: true };
    } catch (error) {
      log.warn('addFlow: Failed to add flow:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add flow'
      };
    }
  }

  /**
   * Generate a draft flow from a natural-language description (POST /api/flow/generate).
   *
   * The returned flow is an UNSAVED draft — it is NOT added to the cache; the caller
   * opens it in the FlowBuilder and persisting happens through addFlow when the user
   * saves. `validation` carries the shared-validator issues (a draft may have errors —
   * they block running, not reviewing).
   */
  async generateFlow(
    description: string,
    modelId: string,
    options?: { allowInstall?: boolean; allowSubflows?: boolean; maxDepth?: number }
  ): Promise<
    | {
        success: true;
        flow: Flow;
        validation: { issues: Array<{ severity: string; code: string; message: string }>; errorCount: number; warningCount: number; isRunnable: boolean };
        /** The whole bundle (root + auto-generated subflow descendants), dependency order (descendants first). */
        flows: Array<{ flow: Flow; validation: { issues: Array<{ severity: string; code: string; message: string }>; errorCount: number; warningCount: number; isRunnable: boolean } }>;
        rootFlowId: string;
        attempts: number;
        installedServers: Array<{ name: string; tools: string[]; alreadyExisted?: boolean }>;
      }
    | { success: false; error: string }
  > {
    log.debug('generateFlow: Entering method', {
      modelId,
      allowInstall: options?.allowInstall,
      allowSubflows: options?.allowSubflows,
      maxDepth: options?.maxDepth,
    });
    try {
      const response = await fetch('/api/flow/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          description,
          modelId,
          allowInstall: options?.allowInstall === true,
          allowSubflows: options?.allowSubflows !== false,
          ...(typeof options?.maxDepth === 'number' ? { maxDepth: options.maxDepth } : {}),
        })
      });

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        return {
          success: false,
          error: data?.error || 'Failed to generate flow'
        };
      }

      // Back-compat: a server that predates the bundle response returns only `flow`.
      const flows = Array.isArray(data.flows) && data.flows.length > 0
        ? data.flows
        : [{ flow: data.flow as Flow, validation: data.validation }];
      log.debug('generateFlow: Draft generated', {
        flowId: data.flow?.id,
        flowCount: flows.length,
        attempts: data.attempts,
        errorCount: data.validation?.errorCount,
        installedServers: data.installedServers?.length ?? 0
      });
      return {
        success: true,
        flow: data.flow as Flow,
        validation: data.validation,
        flows,
        rootFlowId: data.rootFlowId ?? (data.flow as Flow)?.id,
        attempts: data.attempts,
        installedServers: data.installedServers ?? []
      };
    } catch (error) {
      log.warn('generateFlow: Failed to generate flow:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to generate flow'
      };
    }
  }

  /**
   * Revise an existing flow from a natural-language change request (POST /api/flow/improve).
   *
   * Sends the CURRENT flow (nodes/edges/name/description — including unsaved canvas edits)
   * plus the change description; the model returns a revised flow with the SAME id. Like
   * generateFlow the result is an UNSAVED draft (NOT cached) — the builder applies it to the
   * canvas as an undoable change and persisting still happens through updateFlow on Save.
   */
  async improveFlow(
    flow: Flow,
    description: string,
    modelId: string,
    options?: { allowInstall?: boolean; relatedFlows?: Flow[] }
  ): Promise<
    | {
        success: true;
        flow: Flow;
        validation: { issues: Array<{ severity: string; code: string; message: string }>; errorCount: number; warningCount: number; isRunnable: boolean };
        /** The preserved draft bundle, dependency order (descendants first). */
        flows: Array<{ flow: Flow; validation: { issues: Array<{ severity: string; code: string; message: string }>; errorCount: number; warningCount: number; isRunnable: boolean } }>;
        rootFlowId: string;
        attempts: number;
        installedServers: Array<{ name: string; tools: string[]; alreadyExisted?: boolean }>;
      }
    | { success: false; error: string }
  > {
    log.debug('improveFlow: Entering method', { flowId: flow?.id, modelId, allowInstall: options?.allowInstall });
    try {
      const response = await fetch('/api/flow/improve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          flow,
          relatedFlows: options?.relatedFlows,
          description,
          modelId,
          allowInstall: options?.allowInstall === true,
        })
      });

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        return {
          success: false,
          error: data?.error || 'Failed to improve flow'
        };
      }

      log.debug('improveFlow: Draft revised', {
        flowId: data.flow?.id,
        attempts: data.attempts,
        errorCount: data.validation?.errorCount,
        installedServers: data.installedServers?.length ?? 0
      });
      return {
        success: true,
        flow: data.flow as Flow,
        validation: data.validation,
        flows: Array.isArray(data.flows) && data.flows.length > 0
          ? data.flows
          : [{ flow: data.flow as Flow, validation: data.validation }],
        rootFlowId: data.rootFlowId ?? (data.flow as Flow)?.id,
        attempts: data.attempts,
        installedServers: data.installedServers ?? []
      };
    } catch (error) {
      log.warn('improveFlow: Failed to improve flow:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to improve flow'
      };
    }
  }

  /**
   * Atomically (with server-side compensation) persist a child flow and its
   * rewritten parent after the user accepts a Process conversion preview.
   */
  async convertProcessToSubflow(
    parentFlow: Flow,
    childFlow: Flow,
    processNodeId: string,
    expectedUpdatedAt?: number,
  ): Promise<ConvertProcessToSubflowResult> {
    try {
      const response = await fetch(
        `/api/flow/${encodeURIComponent(parentFlow.id)}/convert-process-to-subflow`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentFlow, childFlow, processNodeId, expectedUpdatedAt }),
        },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        return { success: false, error: data?.error || 'Failed to convert Process to Subflow.' };
      }
      const savedParent = data.parentFlow as Flow;
      const savedChild = data.childFlow as Flow;
      if (this.flowsCache) {
        const parentIndex = this.flowsCache.findIndex(flow => flow.id === savedParent.id);
        if (parentIndex >= 0) this.flowsCache[parentIndex] = savedParent;
        else this.flowsCache.push(savedParent);
        if (!this.flowsCache.some(flow => flow.id === savedChild.id)) {
          this.flowsCache.push(savedChild);
        }
      }
      return { success: true, parentFlow: savedParent, childFlow: savedChild };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to convert Process to Subflow.',
      };
    }
  }

  /**
   * Update an existing flow (PUT /api/flow/{id}). Use addFlow to create a new flow.
   *
   * Multi-user mode (#575): the save names the version it started from (the
   * builder's registered version, else the flow's own `updatedAt`). When
   * someone else saved in between, the server answers 409 and the result
   * carries `conflict` instead of saving. With the mode off the server ignores
   * the version.
   */
  async updateFlow(flow: Flow, options: { baseRevision?: string | null } = {}): Promise<{ success: boolean; error?: string; conflict?: EditConflict }> {
    log.debug('updateFlow: Entering method', {
      flowId: flow.id,
      flowName: flow.name,
      nodeCount: flow.nodes.length,
      edgeCount: flow.edges.length
    });

    try {
      const fallbackBase = typeof flow.updatedAt === 'number' ? flowRevision(flow.updatedAt) : null;
      const baseHeaders = baseRevisionHeaders('flow', flow.id, options.baseRevision);
      const response = await fetch(`/api/flow/${encodeURIComponent(flow.id)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(Object.keys(baseHeaders).length > 0 ? baseHeaders : baseRevisionHeaders('flow', flow.id, fallbackBase)),
        },
        body: JSON.stringify(flow)
      });

      if (!response.ok) {
        const errorData = await response.json();
        const conflict = editConflictFrom(response.status, errorData);
        if (conflict) return { success: false, error: conflict.message, conflict };
        return {
          success: false,
          error: errorData.error || 'Failed to update flow'
        };
      }

      const savedFlow = (await response.json()) as Flow;
      // Hand the server's version stamp back to the caller's object, so the
      // page keeps knowing which version it shows (the next save names it).
      if (typeof savedFlow.updatedAt === 'number') flow.updatedAt = savedFlow.updatedAt;
      if (typeof savedFlow.createdAt === 'number') flow.createdAt = savedFlow.createdAt;

      // Update cache
      if (this.flowsCache) {
        const existingFlowIndex = this.flowsCache.findIndex(f => f.id === flow.id);
        if (existingFlowIndex >= 0) {
          this.flowsCache[existingFlowIndex] = savedFlow;
        } else {
          this.flowsCache.push(savedFlow);
        }
      }

      log.debug('updateFlow: Flow updated successfully', { flowId: flow.id });
      return { success: true };
    } catch (error) {
      log.warn('updateFlow: Failed to update flow:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update flow'
      };
    }
  }

  /**
   * Star or file a flow without sending the rest of it (#1555): the server
   * applies only these marks to the flow as saved now, so edits saved in
   * another tab stay. Returns the flow as saved.
   */
  async setFlowLabels(flowId: string, change: FlowLabelsChange): Promise<{ success: true; flow: Flow } | { success: false; error?: string }> {
    try {
      const response = await fetch(`/api/flow/${encodeURIComponent(flowId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change),
      });
      const body = await response.json().catch(() => null) as (Flow & { error?: string }) | null;
      if (!response.ok || !body) return { success: false, error: body?.error };
      if (this.flowsCache) {
        const index = this.flowsCache.findIndex(f => f.id === flowId);
        if (index >= 0) this.flowsCache[index] = body;
      }
      return { success: true, flow: body };
    } catch (error) {
      log.warn('setFlowLabels: Failed to update flow:', error);
      return { success: false, error: error instanceof Error ? error.message : undefined };
    }
  }

  /**
   * Delete a flow by ID. While Personas, automations or other flows still use
   * it, the answer carries `usage` so the page can ask what happens to each
   * place; send the answers as `plan` to switch them and delete (#1389).
   */
  async deleteFlow(flowId: string, plan?: FlowDeletePlan): Promise<FlowDeleteResult> {
    log.debug('deleteFlow: Entering method', { flowId });
    try {
      // Call the API to delete the flow
      const response = await fetch(`/api/flow/${encodeURIComponent(flowId)}`, {
        method: 'DELETE',
        ...(plan ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan }) } : {}),
      });

      if (!response.ok) {
        // A proxy or crash can answer with a non-JSON body. The refusal itself
        // still has to reach the caller as a readable failure.
        const errorData = await response.json().catch(() => null) as Partial<FlowInUseResponse> | { error?: unknown } | null;
        const inUse = errorData && 'code' in errorData && errorData.code === FLOW_IN_USE_CODE && errorData.usage
          ? errorData as FlowInUseResponse
          : null;
        return {
          success: false,
          error: typeof errorData?.error === 'string' && errorData.error
            ? errorData.error
            : 'Failed to delete flow',
          ...(inUse ? { usage: inUse.usage, usageChanged: inUse.changed === true } : {}),
        };
      }

      const body = response.status === 200
        ? await response.json().catch(() => null) as { summary?: FlowDeleteSummary } | null
        : null;
      // Flows that called the deleted one may have changed too; reload them next time.
      this.flowsCache = body?.summary?.flows.length
        ? null
        : this.flowsCache?.filter(flow => flow.id !== flowId) ?? null;

      const counts = {
        runningCopies: Number(response.headers.get('X-FLUJO-Running-Copies') ?? 0),
        needsReplacement: Number(response.headers.get('X-FLUJO-Needs-Replacement') ?? body?.summary?.needsReplacement.length ?? 0),
        automations: Number(response.headers.get('X-FLUJO-Automations') ?? body?.summary?.turnedOffAutomations.length ?? 0),
        flows: Number(response.headers.get('X-FLUJO-Flows') ?? body?.summary?.flows.length ?? 0),
      };
      log.debug('deleteFlow: Flow deleted successfully', { flowId });
      return {
        success: true,
        ...(body?.summary ? { summary: body.summary } : {}),
        trashId: response.headers.get('X-FLUJO-Trash-Id') ?? body?.summary?.trashId,
        counts,
      };
    } catch (error) {
      log.warn('deleteFlow: Failed to delete flow:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Failed to delete flow' 
      };
    }
  }

  /**
   * List a flow's archived versions (newest first). Versions are archived
   * automatically each time an existing flow is overwritten on save.
   */
  async listFlowVersions(flowId: string): Promise<FlowVersionSummary[]> {
    log.debug('listFlowVersions: Entering method', { flowId });
    try {
      const response = await fetch(`/api/flow/${encodeURIComponent(flowId)}/versions`);
      if (!response.ok) {
        const errorData = await response.json().catch(() => null);
        throw new Error(errorData?.error || 'Failed to list flow versions');
      }
      const data = (await response.json()) as { versions: FlowVersionSummary[] };
      return Array.isArray(data.versions) ? data.versions : [];
    } catch (error) {
      log.warn(`listFlowVersions: Failed for flow ${flowId}:`, error);
      return [];
    }
  }

  /**
   * Fetch one archived version with its full flow definition, or null if it no
   * longer exists (history is capped, so old versions are eventually pruned).
   */
  async getFlowVersion(flowId: string, versionId: string): Promise<FlowVersionRecord | null> {
    log.debug('getFlowVersion: Entering method', { flowId, versionId });
    try {
      const response = await fetch(
        `/api/flow/${encodeURIComponent(flowId)}/versions/${encodeURIComponent(versionId)}`
      );
      if (!response.ok) {
        if (response.status === 404) return null;
        const errorData = await response.json().catch(() => null);
        throw new Error(errorData?.error || 'Failed to get flow version');
      }
      return (await response.json()) as FlowVersionRecord;
    } catch (error) {
      log.warn(`getFlowVersion: Failed for ${flowId}/${versionId}:`, error);
      return null;
    }
  }

  /**
   * Create a new node of the specified type at the given position
   */
  createNode(type: string, position: { x: number; y: number }): FlowNode {
    log.debug('createNode: Entering method', { type, position });
    return {
      id: uuidv4(),
      type,
      position,
      data: {
        label: type === 'human'
          ? 'Human step'
          : `${type === 'mcp' ? 'MCP' : type.charAt(0).toUpperCase() + type.slice(1)} Node`,
        type,
        // Guided FlowBuilder does not expose process input modes. Persist its
        // intended "Full conversation" choice explicitly so a newly-created
        // process node can never inherit or be mistaken for latest-message.
        properties:
          type === 'process'
            ? { inputMode: 'full-history' }
            // Static nodes (issue #358) always carry an entries list so the
            // properties modal and validation never see an undefined array.
            : type === 'static'
            ? { entries: [] }
            : type === 'human'
            ? { mode: 'approval', prompt: '' }
            : type === 'subflow'
            ? {
                resultPresentation: 'separate',
                sessionScope: 'per-key',
              }
            : {},
      },
    };
  }

  /**
   * Create the default Start node every flow begins with — the single
   * definition of its shape (label, position, empty prompt template).
   */
  createStartNode(): FlowNode {
    return {
      id: uuidv4(),
      type: 'start',
      position: { x: 250, y: 150 },
      data: {
        label: 'Start Node',
        type: 'start',
        properties: {
          promptTemplate: ''
        }
      }
    };
  }

  /**
   * Create a new flow with a default Start node
   */
  createNewFlow(name: string = 'NewFlow'): Flow {
    log.debug('createNewFlow: Entering method', { name });

    // createdAt/updatedAt are sensible defaults for the unsaved draft; the
    // backend re-stamps them authoritatively on save (#108).
    const now = Date.now();
    return {
      id: uuidv4(),
      name,
      createdAt: now,
      updatedAt: now,
      nodes: [this.createStartNode()],
      edges: [],
    };
  }

  /**
   * Create a history entry for undo/redo functionality
   */
  createHistoryEntry(nodes: FlowNode[], edges: Edge[]): HistoryEntry {
    log.debug('createHistoryEntry: Entering method');
    return {
      nodes: [...nodes],
      edges: [...edges]
    };
  }

  /**
   * Generate sample flow data for testing
   */
  generateSampleFlow(name: string = 'Sample Flow'): Flow {
    log.debug('generateSampleFlow: Entering method', { name });
    
    // Call the API to generate a sample flow
    // For client-side performance, we'll generate it locally instead of making an API call
    const sampleNodes: FlowNode[] = [
      {
        id: '1',
        type: 'start',
        position: { x: 250, y: 50 },
        data: { 
          label: 'Start Node', 
          type: 'start',
          properties: {
            prompt: 'Enter your query here',
            systemMessage: 'You are a helpful assistant',
            temperature: 0.0
          }
        }
      },
      {
        id: '2',
        type: 'process',
        position: { x: 250, y: 200 },
        data: { 
          label: 'Process Node', 
          type: 'process',
          properties: {
            operation: 'transform',
            enabled: true
          }
        }
      },
      {
        id: '3',
        type: 'finish',
        position: { x: 250, y: 350 },
        data: { 
          label: 'Finish Node', 
          type: 'finish',
          properties: {
            format: 'json',
            template: '{ "result": {{data}} }'
          }
        }
      },
      {
        id: '4',
        type: 'mcp',
        position: { x: 450, y: 200 },
        data: { 
          label: 'MCP Node', 
          type: 'mcp',
          properties: {
            channels: 2,
            // NOTE: this `mode: 'parallel'` is unrelated demo scaffolding for an MCP
            // sample node — it is NOT the SubflowNode fan-out feature (issue #102),
            // which is controlled by SubflowNodeProperties.parallelSubflowIds.
            mode: 'parallel'
          }
        }
      }
    ];
    
    const sampleEdges: Edge[] = [
      {
        id: 'e1-2',
        source: '1',
        target: '2',
        type: 'custom'
      },
      {
        id: 'e2-3',
        source: '2',
        target: '3',
        type: 'custom'
      }
    ];
    
    return {
      id: uuidv4(),
      name,
      nodes: sampleNodes,
      edges: sampleEdges,
    };
  }
}

export const flowService = new FlowService();

