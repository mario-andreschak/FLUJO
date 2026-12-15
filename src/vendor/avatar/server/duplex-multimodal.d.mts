export interface DuplexQwenConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface DuplexOpenRouterConfig {
  apiKey: string;
  model: string;
  referer?: string;
  title?: string;
}

export interface DuplexStreamEvent {
  type: 'text' | 'audio' | 'tool_delta' | 'done';
  delta?: string;
  text?: string;
  data?: string;
  transcript?: string;
  index?: number;
  name?: string;
  argumentsDelta?: string;
  backend?: 'qwen' | 'openrouter';
}

export interface DuplexTurnResult {
  backend: 'qwen' | 'openrouter';
  text: string;
  toolCalls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  usage: Record<string, unknown> | null;
  finishReason: string | null;
}

export function frameFingerprint(dataBase64: string): string;
export function compactMultimodalHistory<T extends { role: string; content: unknown }>(messages: T[], maxLiveImages?: number): T[];
export function applyOpenRouterCacheHints<T extends { role: string; content: unknown }>(messages: T[]): T[];

export class DuplexMultimodalSession {
  constructor(config: {
    systemPrompt: string;
    qwen?: DuplexQwenConfig | null;
    openrouter?: DuplexOpenRouterConfig | null;
    preferQwen?: boolean;
    maxLiveImages?: number;
    minFrameIntervalMs?: number;
    fetchImpl?: typeof fetch;
    now?: () => number;
  });

  pushFrame(frame: { dataBase64: string; mimeType?: string; fingerprint?: string }): boolean;
  steer(instruction: string): boolean;
  interrupt(): boolean;
  streamTurn(input?: {
    text?: string;
    audio?: { data: string; format?: string };
    tools?: unknown[];
    maxTokens?: number;
    onEvent?: (event: DuplexStreamEvent) => void;
    signal?: AbortSignal;
  }): Promise<DuplexTurnResult>;
}
