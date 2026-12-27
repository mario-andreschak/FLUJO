import type { FleetErrorText } from '@/shared/fleetModels';
import type { ProblemValues, Refusal } from '@/shared/refusal';
import { Model } from './model';
import OpenAI from 'openai';
import type { ModelMediaPart } from './media';

/**
 * Base response interface for model service operations
 */
export interface ModelServiceResponse extends Partial<Refusal> {
  success: boolean;
}

/**
 * Response for operations that return a list of models
 */
export interface ModelListResponse extends ModelServiceResponse {
  models?: Model[];
}

/**
 * Response for operations that return a single model
 */
export interface ModelOperationResponse extends ModelServiceResponse {
  model?: Model;
  /** The model was saved without its key, because the stored key belongs to this other place. */
  keyNeeded?: string;
}

/**
 * Response for completion generation operations
 * Aligned with OpenAI's response format
 */
export interface CompletionResponse extends ModelServiceResponse {
  content?: string;
  media?: ModelMediaPart[];
  fullResponse?: OpenAI.ChatCompletion;  // Use OpenAI type instead of any
  toolCalls?: Array<{
    name: string;
    args: Record<string, unknown>;  // More specific type than any
    id: string;
    result: string;
  }>;
  newMessages?: OpenAI.ChatCompletionMessageParam[];  // Use OpenAI type
  errorDetails?: {
    message: string;
    name?: string;
    type?: string;  // Added to match OpenAI error format
    code?: string;  // Added to match OpenAI error format
    param?: string; // Added to match OpenAI error format
    status?: number; // HTTP status code
    stack?: string;
  };
}

/**
 * Result of a single transport attempt (SDK or axios) inside a model test.
 */
export interface ModelTestAttempt {
  ok: boolean;
  /** Check was not run; content explains why. Never presented as a pass. */
  skipped?: boolean;
  /** HTTP status code, when one was received. */
  status?: number;
  /** Wall-clock duration of the attempt in milliseconds. */
  durationMs: number;
  /** Assistant content returned on success (trimmed). */
  content?: string;
  /** Token usage reported by the provider, if any. */
  usage?: Record<string, unknown>;
  /** Verbose error payload on failure. */
  error?: {
    name?: string;
    message: string;
    status?: number;
    code?: string;
    /** What the sentence for the code names. */
    values?: ProblemValues;
    type?: string;
    param?: string;
    retryAfter?: string;
    /** Selected response headers (rate-limit hints etc.). */
    headers?: Record<string, string>;
    /** Parsed provider error body, when available. */
    body?: unknown;
    stack?: string;
    /** Why a model of another machine could not answer, for the person's language (#1967). */
    fleet?: FleetErrorText;
  };
}

/** Which adapter/endpoint the flow engine will actually use for this model. */
export interface ModelAdapterRoute {
  /** 'openai' | 'openai-responses' | 'azure' | 'anthropic' | 'gemini' | 'claude-cli' | 'codex-cli' | 'openrouter-media' */
  adapterId: string;
  /** '/chat/completions' | '/images' | '/videos' | 'native SDK' | 'local CLI' | '/responses' */
  endpoint: string;
  reason: string;
  outputModalities?: string[];
}

/**
 * Verbose result of a direct (no flow engine) model connectivity test, used by
 * the "Test" button on the Models page. Runs the request through the hardened
 * OpenAI SDK client and, independently, through axios so transport issues such
 * as "Premature close" can be told apart from genuine provider errors.
 */
export interface ModelTestResult {
  ok: boolean;
  model: string;
  baseUrl?: string;
  provider?: string;
  /** Result of the OpenAI SDK attempt (the path flows actually use). */
  sdk: ModelTestAttempt;
  /** Result of the independent axios attempt (cross-check). */
  axios: ModelTestAttempt;
  /** Human-readable summary of what the two attempts imply. */
  diagnosis: string;
  /** Optional: adapter the execution engine resolves for this model. */
  adapterRoute?: ModelAdapterRoute;
  /** Optional: result of exercising exactly the resolved adapter. */
  adapter?: ModelTestAttempt;
  /** Synthetic FLUJO tool using the production schema/adapter conversion path. */
  tool?: ModelTestAttempt;
  /** Package-owned runtime status; no executable or credential paths. */
  antigravityRuntime?: {
    configuredVersion: string; installed: boolean; verified: boolean; actualVersion: string | null;
    problem?: { code: 'missing' | 'outdated' | 'unsupported' | 'incompatible' | 'unavailable'; message: string };
  };
}

/**
 * Interface for normalized model data from providers
 */
export interface NormalizedModel {
  id: string;
  name: string;
  /** Account/client-advertised reasoning options. */
  reasoningEfforts?: string[];
  /** Codex speed tiers the model lists (for example `priority`, shown as Fast). */
  serviceTiers?: string[];
  description?: string;
  /** The host an Ollama passes the questions to this model on to. */
  passedOnTo?: string;
  /** Provider-advertised input context limit, in tokens. */
  contextWindow?: number;
  /** Provider-advertised maximum completion size, in tokens. */
  maxTokens?: number;
  /**
   * Whether the provider explicitly advertises function/tool calling.
   * Undefined means the provider's model-list endpoint did not expose enough
   * metadata to decide.
   */
  supportsTools?: boolean;
  /** Raw provider capability names, when advertised. */
  supportedParameters?: string[];
  /** Provider-advertised input/output modalities. */
  inputModalities?: string[];
  outputModalities?: string[];
  /** Explicit provider-derived image-input capability. */
  visionInputCapability?: 'supported' | 'unsupported' | 'unknown';
}
