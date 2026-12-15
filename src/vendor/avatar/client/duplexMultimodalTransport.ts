/**
 * Client-side full-duplex multimodal transport for Savia, Nuplex persona avatars, O, and FLUJO.
 * Handles continuous diff-throttled screen/camera frame capture, instant barge-in interruption,
 * live steering, and streaming NDJSON/SSE response delivery.
 */

export interface DuplexFramePacket {
  dataBase64: string;
  mimeType: 'image/webp' | 'image/jpeg';
  width: number;
  height: number;
  at: number;
}

export interface DuplexClientCallbacks {
  onTextDelta?: (delta: string) => void;
  onAudioChunk?: (base64Pcm: string, transcript: string) => void;
  onToolDelta?: (name: string, argsDelta: string) => void;
  onInterrupted?: () => void;
  onDone?: () => void;
}

export interface DuplexClientConfig {
  endpoint: string;
  fetchImpl?: typeof fetch;
  headers?: () => Record<string, string>;
  minFrameIntervalMs?: number;
}

export class DuplexMultimodalClient {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly headers: () => Record<string, string>;
  private readonly minFrameIntervalMs: number;
  private activeController: AbortController | null = null;
  private latestFrame: DuplexFramePacket | null = null;
  private lastFrameAt = 0;

  constructor(config: DuplexClientConfig) {
    this.endpoint = config.endpoint;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.headers = config.headers ?? (() => ({ 'Content-Type': 'application/json' }));
    this.minFrameIntervalMs = Math.max(100, config.minFrameIntervalMs ?? 400);
  }

  /** Stores a freshly captured screen/camera frame subject to rate throttling. */
  pushFrame(frame: DuplexFramePacket): boolean {
    if (this.lastFrameAt && frame.at - this.lastFrameAt < this.minFrameIntervalMs) return false;
    this.latestFrame = frame;
    this.lastFrameAt = frame.at;
    return true;
  }

  /** Instant client-side barge-in: aborts the active streamed turn immediately. */
  interrupt(cb?: DuplexClientCallbacks): boolean {
    if (!this.activeController) return false;
    this.activeController.abort();
    this.activeController = null;
    cb?.onInterrupted?.();
    return true;
  }

  /** Streams one full-duplex turn (text + optional audio + newest screen frame) over NDJSON. */
  async sendTurn(
    input: { text?: string; audioBase64?: string; steer?: string; screenId?: string },
    cb: DuplexClientCallbacks = {},
  ): Promise<void> {
    this.interrupt(cb);
    const controller = new AbortController();
    this.activeController = controller;
    const frame = this.latestFrame;
    this.latestFrame = null;

    try {
      const res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          ...input,
          ...(frame ? { frame } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`duplex_http_${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || controller.signal.aborted) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            const ev = JSON.parse(line) as { type: string; delta?: string; data?: string; transcript?: string; name?: string; argumentsDelta?: string };
            if (ev.type === 'text' && ev.delta) cb.onTextDelta?.(ev.delta);
            else if (ev.type === 'audio' && ev.data) cb.onAudioChunk?.(ev.data, ev.transcript ?? '');
            else if (ev.type === 'tool_delta' && ev.name) cb.onToolDelta?.(ev.name, ev.argumentsDelta ?? '');
            else if (ev.type === 'done') cb.onDone?.();
          }
        }
      } finally {
        reader.releaseLock();
      }
    } finally {
      if (this.activeController === controller) this.activeController = null;
    }
  }
}
