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
  /** Stops the discovery when the run is stopped. */
  signal?: AbortSignal;
  /** Current owner capability for protected discovery and root-update suppression. */
  executionExtensionContext?: import('@/backend/execution/extensions').ExecutionExtensionContext;
}

// Result of MCP node processing
export interface MCPNodeProcessingResult {
  availableTools: ToolDefinition[];
}
