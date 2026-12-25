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
export declare class DuplexMultimodalClient {
    private readonly endpoint;
    private readonly fetchImpl;
    private readonly headers;
    private readonly minFrameIntervalMs;
    private activeController;
    private latestFrame;
    private lastFrameAt;
    constructor(config: DuplexClientConfig);
    /** Stores a freshly captured screen/camera frame subject to rate throttling. */
    pushFrame(frame: DuplexFramePacket): boolean;
    /** Instant client-side barge-in: aborts the active streamed turn immediately. */
    interrupt(cb?: DuplexClientCallbacks): boolean;
    /** Streams one full-duplex turn (text + optional audio + newest screen frame) over NDJSON. */
    sendTurn(input: {
        text?: string;
        audioBase64?: string;
        steer?: string;
        screenId?: string;
    }, cb?: DuplexClientCallbacks): Promise<void>;
}
