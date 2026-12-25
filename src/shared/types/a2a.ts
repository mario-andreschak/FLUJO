/**
 * Agent-to-Agent (A2A) protocol shapes shared by FLUJO's A2A server, client,
 * peer registry, meeting participants, and Talk target picker.
 */

export const A2A_PROTOCOL_VERSION = '0.3.0' as const;

export type A2ATaskState =
  | 'submitted'
  | 'working'
  | 'input-required'
  | 'completed'
  | 'canceled'
  | 'failed'
  | 'rejected'
  | 'auth-required'
  | 'unknown';

export interface A2AAgentProvider {
  organization: string;
  url: string;
}

export interface A2AAgentCapabilities {
  streaming?: boolean;
  pushNotifications?: boolean;
  stateTransitionHistory?: boolean;
}

export interface A2AAgentSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples?: string[];
  inputModes?: string[];
  outputModes?: string[];
}

export interface A2AAgentCard {
  protocolVersion?: string;
  name: string;
  description: string;
  url: string;
  preferredTransport?: 'JSONRPC' | 'GRPC' | 'HTTP+JSON';
  /** Where the agent answers in which version, as protocol 1.0 writes it. */
  supportedInterfaces?: Array<{ url: string; protocolBinding: string; protocolVersion: string }>;
  /** The customer an agent of protocol 1.0 wants named in every request. */
  tenant?: string;
  version: string;
  provider?: A2AAgentProvider;
  capabilities: A2AAgentCapabilities;
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: A2AAgentSkill[];
}

export interface A2ATextPart {
  kind: 'text';
  text: string;
  metadata?: Record<string, unknown>;
}

export interface A2ADataPart {
  kind: 'data';
  data: unknown;
  metadata?: Record<string, unknown>;
}

/** A picture or another file: its content as base64 in `bytes`, or where it can be fetched. */
export interface A2AFile {
  name?: string;
  mimeType?: string;
  bytes?: string;
  uri?: string;
}

export interface A2AFilePart {
  kind: 'file';
  file: A2AFile;
  metadata?: Record<string, unknown>;
}

export type A2APart = A2ATextPart | A2ADataPart | A2AFilePart;

export interface A2AMessage {
  kind: 'message';
  messageId: string;
  role: 'user' | 'agent';
  parts: A2APart[];
  contextId?: string;
  taskId?: string;
  metadata?: Record<string, unknown>;
}

export interface A2AArtifact {
  artifactId: string;
  name?: string;
  description?: string;
  parts: A2APart[];
  metadata?: Record<string, unknown>;
}

export interface A2ATaskStatus {
  state: A2ATaskState;
  message?: A2AMessage;
  timestamp: string;
}

export interface A2ATask {
  kind: 'task';
  id: string;
  contextId: string;
  status: A2ATaskStatus;
  artifacts?: A2AArtifact[];
  history?: A2AMessage[];
  metadata?: Record<string, unknown>;
}

export interface A2ATaskStatusUpdateEvent {
  kind: 'status-update';
  taskId: string;
  contextId: string;
  status: A2ATaskStatus;
  final: boolean;
  metadata?: Record<string, unknown>;
}

export interface A2ATaskArtifactUpdateEvent {
  kind: 'artifact-update';
  taskId: string;
  contextId: string;
  artifact: A2AArtifact;
  append?: boolean;
  lastChunk?: boolean;
  metadata?: Record<string, unknown>;
}

export type A2AStreamEvent = A2ATaskStatusUpdateEvent | A2ATaskArtifactUpdateEvent;

export interface A2AJsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface A2AJsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface A2AJsonRpcSuccessResponse<T = unknown> {
  jsonrpc: '2.0';
  id: string | number | null;
  result: T;
}

export interface A2AJsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  error: A2AJsonRpcError;
}

export type A2AJsonRpcResponse<T = unknown> =
  | A2AJsonRpcSuccessResponse<T>
  | A2AJsonRpcErrorResponse;

/** Saved external A2A peer as exposed to UI and tools (never includes auth tokens). */
export interface A2APeerView {
  id: string;
  name: string;
  url: string;
  cardUrl: string;
  endpointUrl: string;
  hasAuthToken: boolean;
  localModelId?: string;
  card: A2AAgentCard;
  createdAt: number;
  updatedAt: number;
  lastCheckedAt: number;
}

export interface RegisterA2APeerInput {
  id?: string;
  url: string;
  name?: string;
  authToken?: string;
  /** Another address the agent's card names, which the person agreed to; the access key goes there too. */
  confirmedOrigin?: string;
}

export interface A2AInvokeRequest {
  message: string;
  contextId?: string;
  taskId?: string;
  skillId?: string;
}

export interface A2AInvokeResult {
  answer: string;
  /** Pictures and other files of the answer. */
  files?: A2AFile[];
  contextId?: string;
  taskId?: string;
  state: A2ATaskState;
  peerId?: string;
  peerName?: string;
}
