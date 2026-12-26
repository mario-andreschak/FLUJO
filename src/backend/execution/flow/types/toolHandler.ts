import type { MissingApp } from '@/shared/types/mcp/missingApp';
import { ToolDefinition, MCPNodeReference } from '../types';
import OpenAI from 'openai';

// Input for tool preparation
export interface ToolPreparationInput {
  availableTools: ToolDefinition[];
}

// Result of tool preparation
export interface ToolPreparationResult {
  tools: OpenAI.ChatCompletionFunctionTool[];
}

// Input for MCP node processing
export interface MCPNodeProcessingInput {
  mcpNodes: MCPNodeReference[];
  /** The chat whose person can be asked to turn the browser on. */
  conversationId?: string;
  /** Tokens the step's AI can read at once; decides how long the list of skills may be. */
  contextWindow?: number;
  /** The apps this run could not use before. The step does not wait again for one that did not start. */
  triedApps?: readonly MissingApp[];
  /** Stops the discovery when the run is stopped. */
  signal?: AbortSignal;
  /** Current owner capability for protected discovery and root-update suppression. */
  executionExtensionContext?: import('@/backend/execution/extensions').ExecutionExtensionContext;
}

// Result of MCP node processing
export interface MCPNodeProcessingResult {
  availableTools: ToolDefinition[];
  /** The apps that cannot be used right now. Their tools are not among the others. */
  missingApps?: MissingApp[];
}
