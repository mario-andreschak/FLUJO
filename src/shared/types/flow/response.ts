import { Flow } from './flow';

/**
 * Base response interface for flow service operations
 */
export interface FlowServiceResponse {
  success: boolean;
  error?: string;
}

/**
 * Response interface for operations that return a flow
 */
export interface FlowOperationResponse extends FlowServiceResponse {
  flow?: Flow;
}

/**
 * Response interface for operations that return a list of flows
 */
export interface FlowListResponse extends FlowServiceResponse {
  flows?: Flow[];
}

/**
 * Node execution tracker entry
 */
export interface NodeExecutionTrackerEntry {
  nodeType: string;
  timestamp: string;
  // Properties for different node types
  error?: string;
  errorDetails?: Record<string, unknown>;
  content?: string;
  toolCallsCount?: number;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  result?: string;
  nodeId?: string;
  nodeName?: string;
  modelDisplayName?: string;
  modelTechnicalName?: string;
  allowedTools?: string;
}
