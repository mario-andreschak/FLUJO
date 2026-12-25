/**
 * Embedding provider types and capabilities.
 * Only OpenAI-shaped adapters (openai/azure) support embeddings;
 * native Gemini/Anthropic and CLI-backed adapters are explicitly rejected.
 */

import type { ModelAdapter, ModelProvider } from './provider';

/**
 * Embedding capability gate: checks whether a model adapter can produce embeddings.
 * Only returns true for adapters that expose .embeddings.create via OpenAI SDK.
 */
export function supportsEmbeddings(adapter: ModelAdapter | undefined): adapter is 'openai' | 'azure' {
  return adapter === 'openai' || adapter === 'azure';
}

/**
 * Error raised when attempting to use embeddings with an unsupported adapter.
 * This is a typed capability error, not a runtime 400 from the provider.
 */
export class EmbeddingCapabilityError extends Error {
  constructor(
    public readonly adapter: ModelAdapter | undefined,
    public readonly modelId: string,
    message: string,
  ) {
    super(message);
    this.name = 'EmbeddingCapabilityError';
  }
}

/**
 * Embedding request / response types for the embedding provider.
 */
export interface EmbeddingInput {
  /** Text to embed (single string, not batch). */
  text: string;
  /** Model ID (must be an embedding model, not a completion model). */
  modelId: string;
  /** Optional: dimensions to request (some models support it). */
  dimensions?: number;
}

export interface EmbeddingOutput {
  /** Vector embedding (normalized to unit length for cosine similarity). */
  vector: number[];
  /** Number of dimensions in the vector. */
  dimensions: number;
  /** Model ID used. */
  modelId: string;
  /** Digest of the input text (for cache invalidation on content change). */
  contentDigest: string;
}
