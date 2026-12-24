import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { createLogger } from '@/utils/logger';
import { findBindings } from '@/utils/shared';
import { resolveNonSecretGlobalVars } from '@/backend/utils/resolveGlobalVars';
import { ExecutionExtensionError } from '@/backend/execution/extensions';
import type { MCPNodeReference } from '@/backend/execution/flow/types';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { resolveModelGuidance } from '@/shared/types/model/guidance';
import type { GuidanceLevel } from '@/shared/types/model/guidanceChoice';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import {
  FLUJO_SYSTEM_SECTIONS_SLOT,
  buildFlujoSystemPrompt,
  estimateFlujoSystemPromptContext,
  normalizeExcludedSystemPromptSections,
  type FlujoSystemPromptContext,
  type FlujoSystemPromptSectionId,
} from '@/shared/utils/flujoSystemPrompt';

const log = createLogger('backend/utils/PromptRenderer');

interface PromptNodeProperties {
  promptTemplate?: unknown;
  boundModel?: unknown;
  excludeModelPrompt?: unknown;
  excludeStartNodePrompt?: unknown;
  excludeSystemPrompt?: unknown;
  excludeSystemPromptSections?: unknown;
}

export interface PromptRenderOptions {
  /** Process preparation's detached catalog model; never reread it mid-render. */
  admittedModel?: Model;
  /** The model the step names, when `admittedModel` stands in for it. */
  admittedFor?: string;
  /** The caller's requested view, recorded in the render log; tool pills stay readable pills in both. */
  renderMode?: 'raw' | 'rendered';
  includeConversationHistory?: boolean;
  excludeModelPrompt?: boolean; // Override node's excludeModelPrompt setting
  excludeStartNodePrompt?: boolean; // Override node's excludeStartNodePrompt setting
  excludeSystemPrompt?: boolean; // Override node's excludeSystemPrompt setting (FLUJO's # GENERAL INFORMATION sections)
  /** Override the node's list of FLUJO system sections to leave out. */
  excludeSystemPromptSections?: FlujoSystemPromptSectionId[];
  /**
   * What the step can really use, which picks FLUJO's system sections.
   * 'deferred' leaves {@link FLUJO_SYSTEM_SECTIONS_SLOT} for a caller that
   * learns its tools after rendering. Omitted: estimated from the flow graph.
   */
  systemPromptContext?: FlujoSystemPromptContext | 'deferred';
  /**
   * The guidance level of a conversation's saved instructions. Omitted: the
   * level the step's model gets now, as a new conversation would.
   */
  guidance?: GuidanceLevel;
  /** Reject resource pills before any MCP connection in protected execution. */
  rejectResourceBindings?: boolean;
  /**
   * Immutable Flow definition supplied by a trusted execution boundary. Runtime
   * prompt composition must read authored prompts and model bindings from the
   * same snapshot as the graph being executed. Design-time callers omit this
   * and continue to resolve the current stored Flow by ID.
   */
  flowSnapshot?: Flow;
  /**
   * Called once per successfully resolved `${resource:...}` pill. The renderer
   * stays state-agnostic (no SharedState/EmitFn here); run-time callers
   * (ProcessNode.prep) forward this to the run's event stream as a
   * resource:read event, while design-time renders (the prompt-renderer API
   * route) pass nothing and stay silent.
   */
  onResourceRead?: (info: { server: string; uri: string; mimeType?: string; size?: number }) => void | Promise<void>;
}

export class PromptRenderer {
  /**
   * Resolve references in a chat message for the model-facing wire projection.
   * The caller keeps the original serialized message in SharedState; this method
   * only expands resources authorized for the current ProcessNode and non-secret
   * globals. Tool references always remain literal and never invoke a tool.
   * Unauthorized or unreadable references also remain literal.
   */
  async resolveChatMessageReferences(
    message: string,
    mcpNodes: MCPNodeReference[],
    onResourceRead?: PromptRenderOptions['onResourceRead'],
  ): Promise<string> {
    const matches = findBindings(message);
    let resolved = message;

    if (matches.length > 0) {
      let result = '';
      let cursor = 0;
      for (const match of matches) {
        result += message.slice(cursor, match.index);
        cursor = match.index + match.fullMatch.length;

        if (match.kind === 'tool') {
          // A tool pill is descriptive context only. It must never trigger a call.
          result += match.fullMatch;
          continue;
        }

        const authorized = mcpNodes.some((mcpNode) => {
          if (mcpNode.properties.boundServer !== match.server) return false;
          const enabled = mcpNode.properties.enabledResources;
          return enabled === undefined || enabled === 'all' || enabled.includes(match.name);
        });
        result += authorized
          ? await this.renderResourceBinding(
              match.server,
              match.name,
              onResourceRead,
              match.fullMatch,
            )
          : match.fullMatch;
      }
      result += message.slice(cursor);
      resolved = result;
    }

    return await resolveNonSecretGlobalVars(resolved) as string;
  }

  /**
   * Main method to render a complete prompt
   * 
   * @param flowId - The ID of the flow
   * @param nodeId - The ID of the node
   * @param options - Rendering options
   * @returns The rendered prompt
   */
  async renderPrompt(flowId: string, nodeId: string, options?: PromptRenderOptions): Promise<string> {
    const renderMode = options?.renderMode || 'rendered';
    const includeConversationHistory = options?.includeConversationHistory || false;

    log.info(`Rendering prompt for node ${nodeId} in flow ${flowId}`, { renderMode, includeConversationHistory });

    // Get the node prompt and exclusion settings
    const {
      prompt: nodePrompt,
      excludeModelPrompt: nodeExcludeModelPrompt,
      excludeStartNodePrompt: nodeExcludeStartNodePrompt,
      excludeSystemPrompt: nodeExcludeSystemPrompt,
      excludeSystemPromptSections: nodeExcludedSections,
    } = await this.findNodePrompt(nodeId, flowId, options?.flowSnapshot);

    // Use options to override node settings if provided
    const excludeModelPrompt = options?.excludeModelPrompt !== undefined
      ? options?.excludeModelPrompt
      : nodeExcludeModelPrompt;

    const excludeStartNodePrompt = options?.excludeStartNodePrompt !== undefined
      ? options?.excludeStartNodePrompt
      : nodeExcludeStartNodePrompt;

    const excludeSystemPrompt = options?.excludeSystemPrompt !== undefined
      ? options?.excludeSystemPrompt
      : nodeExcludeSystemPrompt;

    log.debug('Exclusion settings', {
      excludeModelPrompt,
      excludeStartNodePrompt,
      excludeSystemPrompt,
      fromOptions: {
        excludeModelPrompt: options?.excludeModelPrompt !== undefined,
        excludeStartNodePrompt: options?.excludeStartNodePrompt !== undefined,
        excludeSystemPrompt: options?.excludeSystemPrompt !== undefined
      }
    });

    // Build the complete prompt
    let completePrompt = '';
    let functionCallingSchema: string | null = null;

    // 1. Start Node Prompt (if not excluded)
    if (!excludeStartNodePrompt) {
      const startNodePrompt = await this.findStartNodePrompt(flowId, options?.flowSnapshot);
      if (startNodePrompt) {
        log.debug('Adding start node prompt', { length: startNodePrompt.length });
        completePrompt += startNodePrompt + '\n\n';
      }
    }

    // 2. Model Prompt (if not excluded)
    if (!excludeModelPrompt) {
      const modelPromptResult = await this.findModelPrompt(nodeId, flowId, options?.flowSnapshot, options?.admittedModel, options?.admittedFor);
      if (modelPromptResult.prompt) {
        log.debug('Adding model prompt', { modelId: modelPromptResult.modelId, length: modelPromptResult.prompt.length });
        completePrompt += modelPromptResult.prompt + '\n\n';
      }

      // Store function calling schema for later use
      functionCallingSchema = modelPromptResult.functionCallingSchema;

      // Add reasoning schema if available
      if (modelPromptResult.reasoningSchema) {
        completePrompt += `Please use the following pattern to mark your reasoning: ${modelPromptResult.reasoningSchema}\n\n`;
      }

      // Add function calling schema if available
      if (functionCallingSchema) {
        completePrompt += `Please use the following pattern to use a tool: ${functionCallingSchema}\n\n`;
      }

    }

    // 2b. FLUJO's own sections, each only when the step can use what it
    // describes. "Exclude system prompt" (issue #67) drops all of them;
    // excludeSystemPromptSections drops single ones.
    if (!excludeSystemPrompt) {
      const context = options?.systemPromptContext;
      if (context === 'deferred') {
        completePrompt += FLUJO_SYSTEM_SECTIONS_SLOT;
      } else {
        const excludedSections = options?.excludeSystemPromptSections !== undefined
          ? normalizeExcludedSystemPromptSections(options.excludeSystemPromptSections)
          : nodeExcludedSections;
        const flow = options?.flowSnapshot ?? await flowService.getFlow(flowId);
        completePrompt += buildFlujoSystemPrompt(
          context ?? {
            ...estimateFlujoSystemPromptContext(flow, nodeId),
            guidance: options?.guidance ?? await this.previewGuidance(flow, nodeId),
          },
          excludedSections,
        );
      }
    }

    // 3. Node Prompt
    if (nodePrompt) {
      completePrompt += `# YOUR OPERATIONAL INSTRUCTION:\n`
      log.debug('Adding node prompt', { length: nodePrompt.length });
      completePrompt += nodePrompt + `\n`;
    }

    // 4. Resolve binding pills: tool pills stay readable, resource pills are inlined
    completePrompt = await this.resolveBindings(completePrompt, options?.onResourceRead, options?.rejectResourceBindings);

    // 5. Add placeholder for conversation history if requested
    if (includeConversationHistory) {
      log.debug('Adding conversation history placeholder');
      completePrompt += '\n\n[Conversation History will be included here]';
    }

    log.info('Prompt rendering completed', {
      totalLength: completePrompt.length,
      hasStartNodePrompt: !excludeStartNodePrompt,
      hasModelPrompt: !excludeModelPrompt,
      hasSystemPrompt: !excludeSystemPrompt,
      hasNodePrompt: !!nodePrompt,
      includesConversationHistory: includeConversationHistory
    });

    return completePrompt;
  }

  /**
   * Find the start node of a flow and return its prompt template
   * 
   * @param flowId - The ID of the flow
   * @returns The prompt template of the start node
   */
  private async findStartNodePrompt(flowId: string, flowSnapshot?: Flow): Promise<string> {
    log.debug(`Finding start node prompt for flow ${flowId}`);

    // Get the flow
    const flow = flowSnapshot ?? await flowService.getFlow(flowId);
    if (!flow) {
      log.warn(`Flow not found: ${flowId}`);
      return '';
    }

    // Find the start node
    const startNode = flow.nodes.find(node => node.type === 'start');
    if (!startNode) {
      log.warn(`Start node not found in flow: ${flowId}`);
      return '';
    }

    // Return the prompt template
    const properties = startNode.data.properties as PromptNodeProperties | undefined;
    const promptTemplate = typeof properties?.promptTemplate === 'string'
      ? properties.promptTemplate
      : '';
    log.debug(`Found start node prompt`, {
      nodeId: startNode.id,
      length: promptTemplate.length
    });

    return promptTemplate;
  }

  /** The guidance level the step's model gets now, decided where the run decides it. */
  private async previewGuidance(flow: Flow | null | undefined, nodeId: string): Promise<GuidanceLevel> {
    const boundModel = (flow?.nodes.find(node => node.id === nodeId)?.data.properties as PromptNodeProperties | undefined)?.boundModel;
    if (typeof boundModel !== 'string') return 'full';
    const model = await modelService.getModel(boundModel);
    if (!model) return 'full';
    return resolveModelGuidance(model, model.fallbackPolicy ? await modelService.loadModels() : []).level;
  }

  /**
   * Find the model assigned to a node and return its prompt template
   * 
   * @param nodeId - The ID of the node
   * @param flowId - The ID of the flow
   * @returns The prompt template of the model, the model ID, and the reasoning and function calling schemas
   */
  private async findModelPrompt(nodeId: string, flowId: string, flowSnapshot?: Flow, admittedModel?: Model, admittedFor = admittedModel?.id): Promise<{
    prompt: string;
    modelId: string | null;
    reasoningSchema: string | null;
    functionCallingSchema: string | null;
  }> {
    log.debug(`Finding model prompt for node ${nodeId} in flow ${flowId}`);

    // Get the flow
    const flow = flowSnapshot ?? await flowService.getFlow(flowId);
    if (!flow) {
      log.warn(`Flow not found: ${flowId}`);
      return { prompt: '', modelId: null, reasoningSchema: null, functionCallingSchema: null };
    }

    // Find the node
    const node = flow.nodes.find(n => n.id === nodeId);
    if (!node) {
      log.warn(`Node not found: ${nodeId} in flow: ${flowId}`);
      return { prompt: '', modelId: null, reasoningSchema: null, functionCallingSchema: null };
    }

    // Check if the node has a bound model
    const properties = node.data.properties as PromptNodeProperties | undefined;
    const modelId = typeof properties?.boundModel === 'string' ? properties.boundModel : undefined;
    if (!modelId) {
      log.debug(`No model bound to node ${nodeId}`);
      return { prompt: '', modelId: null, reasoningSchema: null, functionCallingSchema: null };
    }

    // Get the model
    if (admittedModel && modelId !== admittedFor) {
      throw new ExecutionExtensionError('execution_model_binding_changed');
    }
    const model = admittedModel ?? await modelService.getModel(modelId);
    if (!model) {
      log.warn(`Model not found: ${modelId}`);
      return { prompt: '', modelId: null, reasoningSchema: null, functionCallingSchema: null };
    }

    // Return the model's prompt template, reasoning schema, and function calling schema
    const promptTemplate = model.promptTemplate || '';
    const reasoningSchema = model.reasoningSchema || null;
    const functionCallingSchema = model.functionCallingSchema || null;

    log.debug(`Found model prompt`, {
      modelId,
      modelName: model.name,
      length: promptTemplate.length,
    });

    return {
      prompt: promptTemplate,
      modelId,
      reasoningSchema,
      functionCallingSchema
    };
  }

  /**
   * Find a node's prompt template and exclusion settings
   * 
   * @param nodeId - The ID of the node
   * @param flowId - The ID of the flow
   * @returns The node's prompt template and exclusion settings
   */
  private async findNodePrompt(nodeId: string, flowId: string, flowSnapshot?: Flow): Promise<{
    prompt: string;
    excludeModelPrompt: boolean;
    excludeStartNodePrompt: boolean;
    excludeSystemPrompt: boolean;
    excludeSystemPromptSections: FlujoSystemPromptSectionId[];
  }> {
    log.debug(`Finding node prompt for node ${nodeId} in flow ${flowId}`);
    const nothing = {
      prompt: '',
      excludeModelPrompt: false,
      excludeStartNodePrompt: false,
      excludeSystemPrompt: false,
      excludeSystemPromptSections: [],
    };

    // Get the flow
    const flow = flowSnapshot ?? await flowService.getFlow(flowId);
    if (!flow) {
      log.warn(`Flow not found: ${flowId}`);
      return nothing;
    }

    // Find the node
    const node = flow.nodes.find(n => n.id === nodeId);
    if (!node) {
      log.warn(`Node not found: ${nodeId} in flow: ${flowId}`);
      return nothing;
    }

    // Return the node's prompt template and exclusion settings
    const properties = node.data.properties as PromptNodeProperties | undefined;
    const promptTemplate = typeof properties?.promptTemplate === 'string' ? properties.promptTemplate : '';
    const excludeModelPrompt = properties?.excludeModelPrompt === true;
    const excludeStartNodePrompt = properties?.excludeStartNodePrompt === true;
    const excludeSystemPrompt = properties?.excludeSystemPrompt === true;

    log.debug(`Found node prompt and settings`, {
      length: promptTemplate.length,
      excludeModelPrompt,
      excludeStartNodePrompt,
      excludeSystemPrompt
    });

    return {
      prompt: promptTemplate,
      excludeModelPrompt,
      excludeStartNodePrompt,
      excludeSystemPrompt,
      excludeSystemPromptSections: normalizeExcludedSystemPromptSections(properties?.excludeSystemPromptSections),
    };
  }

  /**
   * Resolve binding pills (`${tool:...}` / `${resource:...}`, plus legacy `${_-_-_..}`).
   *
   * Tool pills stay as the readable pill in every render mode: the model references
   * the tool by that name and receives its schema through the tool list. Resource
   * pills are always resolved to their contents — a literal `${resource:...}` in the
   * prompt would be meaningless to the model; the whole point of binding a resource
   * is to inline its data at run time.
   *
   * Walks matches by index against the original string so duplicate pills resolve
   * independently (no fragile first-occurrence `.replace`).
   */
  private async resolveBindings(
    prompt: string,
    onResourceRead?: PromptRenderOptions['onResourceRead'],
    rejectResourceBindings = false,
  ): Promise<string> {
    const matches = findBindings(prompt);
    if (rejectResourceBindings && matches.some(match => match.kind === 'resource')) {
      throw new ExecutionExtensionError('execution_resource_binding_forbidden');
    }
    if (matches.length === 0) {
      return prompt;
    }
    log.debug(`Resolving ${matches.length} binding pills`);

    let result = '';
    let cursor = 0;
    for (const m of matches) {
      result += prompt.slice(cursor, m.index);
      cursor = m.index + m.fullMatch.length;

      result += m.kind === 'resource'
        ? await this.renderResourceBinding(m.server, m.name, onResourceRead)
        : m.fullMatch;
    }
    result += prompt.slice(cursor);

    log.debug('Resolved binding pills');
    return result;
  }

  /** Ensure a server is connected, force-connecting once if needed. */
  private async ensureConnected(serverName: string): Promise<boolean> {
    let status = await mcpService.getServerStatus(serverName);
    if (status.status !== 'connected') {
      log.debug(`force connect ${serverName}`);
      await mcpService.connectServer(serverName);
      status = await mcpService.getServerStatus(serverName);
    }
    return status.status === 'connected';
  }

  /**
   * Resolve a resource pill into its contents, inlined as a clearly-delimited block.
   * On failure, emits a visible note rather than leaving the meaningless raw pill.
   */
  private async renderResourceBinding(
    serverName: string,
    uri: string,
    onResourceRead?: PromptRenderOptions['onResourceRead'],
    failureFallback?: string,
  ): Promise<string> {
    for (let retryCount = 0; retryCount < 3; retryCount++) {
      try {
        if (await this.ensureConnected(serverName)) {
          const result = await mcpService.readResource(serverName, uri);
          if (result.success && result.data) {
            const text = this.formatResourceContents(result.data);
            try {
              const first = (result.data as { contents?: Array<{ mimeType?: string; text?: string; blob?: string }> })?.contents?.[0];
              await onResourceRead?.({
                server: serverName,
                uri,
                mimeType: first?.mimeType,
                size: typeof first?.text === 'string' ? first.text.length
                  : typeof first?.blob === 'string' ? Math.floor(first.blob.length * 3 / 4)
                  : undefined,
              });
            } catch (error) {
              // Ordinary design-time observers remain best-effort.  A tagged
              // execution-fence failure is a run-level stop and must not be
              // swallowed after a remote resource read returns late.
              if ((error as { code?: unknown })?.code === 'flow_execution_authority_lost') throw error;
            }
            return `\n[Resource ${uri} (from ${serverName})]:\n${text}\n`;
          }
          log.warn(`Failed to read resource ${uri} from ${serverName}: ${result.error}`);
          // A genuine read error (bad uri, etc.) won't fix itself on retry — stop early.
          return failureFallback
            ?? `[Resource ${uri} from ${serverName} could not be read: ${result.error || 'unknown error'}]`;
        }
        log.warn(`Server not connected for resource read: ${serverName}`);
      } catch (error) {
        if ((error as { code?: unknown })?.code === 'flow_execution_authority_lost') throw error;
        log.warn(`Error resolving resource pill (attempt ${retryCount + 1}): ${uri}`, error);
      }
      await this.delay(Math.pow(2, retryCount + 1) * 100);
    }
    return failureFallback ?? `[Resource ${uri} from ${serverName} is currently unavailable]`;
  }

  /** Flatten an MCP ReadResourceResult into plain text for prompt inlining. */
  private formatResourceContents(data: ReadResourceResult): string {
    const contents = data.contents;
    if (!Array.isArray(contents) || contents.length === 0) return '(empty resource)';
    return contents
      .map((c) => {
        if ('text' in c && typeof c.text === 'string') return c.text;
        if ('blob' in c && typeof c.blob === 'string') {
          // Don't inline base64, but keep the reference actionable: the model
          // can read the bytes back through MCP resources/read if it needs them.
          const kb = Math.round((c.blob.length * 3 / 4) / 1024);
          return `[binary ${c.mimeType || 'data'} (~${kb} KB)${c.uri ? ` at ${c.uri}` : ''} — not inlined; readable via MCP resources/read]`;
        }
        return JSON.stringify(c);
      })
      .join('\n\n');
  }

  // Helper method for delay between retries
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Export a singleton instance
export const promptRenderer = new PromptRenderer();
