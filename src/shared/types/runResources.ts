/**
 * Run-scoped resources (Tier 3 data flow).
 *
 * A run resource is a data artifact produced during a flow run — a captured
 * tool result (screenshot, generated file, big text output), a node's
 * `captureResource` output, or a native MCP resource_link a tool returned.
 * Each one gets a `flujo://run/<conversationId>/<id>` URI and is served back
 * through the internal "flujo" MCP server (resources/list + resources/read),
 * so both later flow steps and external MCP clients can address it.
 *
 * The registry entry carries lineage: which node/tool call produced it
 * (`producedBy`) and every read since (`readBy`) — this is what makes data
 * *trackable* through a flow rather than an opaque blob inside a message.
 *
 * Shared (browser + backend) on purpose: the frontend renders entries in the
 * run-data panel; only the store implementation is backend-only.
 */

/** URI prefix for all run-scoped resources. */
export const RUN_RESOURCE_SCHEME = 'flujo://run/';

export type RunResourceKind = 'text' | 'image' | 'audio' | 'blob' | 'link';

/**
 * How a resource came to exist.
 *  - 'tool-result': an MCP tool result auto-captured (image/audio/blob/large text).
 *  - 'capture': a node's explicit write_resource / captureResource output.
 *  - 'mcp-link': a native MCP resource_link a tool returned.
 *  - 'tool-args': oversized tool-call PARAMETERS captured for later dereference
 *    (issue #168), keyed by the producing `toolCallId`.
 *  - 'snapshot': a bounded before/after filesystem change artifact.
 *  - 'model-output': binary media returned directly by a model.
 *  - 'user-input': a file attached by a human to a chat or meeting turn.
 *  - 'compaction-artifact': immutable projected-source/summary wire artifact.
 */
export type RunResourceSource =
  | 'tool-result'
  | 'capture'
  | 'mcp-link'
  | 'tool-args'
  | 'snapshot'
  | 'model-output'
  | 'user-input'
  | 'visual-archive'
  | 'compaction-artifact'
  | 'image-input';

export interface RunResourceProducer {
  source: RunResourceSource;
  /** Exact transcript payload represented by this resource, when applicable. */
  payloadRole?: 'tool-arguments' | 'tool-message';
  /** Flow node that was executing when the resource was produced. */
  nodeId?: string;
  nodeName?: string;
  /** MCP server of the producing tool call (source 'tool-result'/'mcp-link'). */
  server?: string;
  toolName?: string;
  /**
   * OpenAI tool_call_id of the producing call. This is the stable lineage key:
   * runFlow regenerates tool-MESSAGE ids after processToolCalls, so message ids
   * must never be used here.
   */
  toolCallId?: string;
  /** Immutable summarizing-compaction artifact lineage. */
  artifactId?: string;
  sourceDigest?: string;
  projectionDigest?: string;
}

export interface RunResourceAccess {
  /** ms since epoch. */
  at: number;
  /** Mechanism of the read — mirrors ResourceReadEvent['source'] minus 'pill'
   * (pills read via the MCP layer and arrive here as 'mcp-read'). 'tool-read'
   * is a model-initiated read via the synthetic `read_resource` tool (#168). */
  source: 'res-ref' | 'node' | 'mcp-read' | 'tool-read';
  nodeId?: string;
}

export interface RunResourceVerification {
  at: number;
  expectedSha256: string;
  actualSha256: string;
  ok: boolean;
  source: RunResourceAccess['source'];
  nodeId?: string;
}

export interface RunResourceEntry {
  idempotencyKey?: string;
  effectFingerprint?: string;
  /** uuid; also the payload file stem on disk. */
  id: string;
  /** flujo://run/<conversationId>/<id> */
  uri: string;
  conversationId: string;
  /**
   * Optional stable name (from `captureResource`), unique per conversation:
   * writing the same name again replaces the previous entry, so `${res:NAME}`
   * always resolves to the latest value (mirrors captureVariable semantics).
   */
  name?: string;
  mimeType?: string;
  /** Bytes stored on disk (0 for kind 'link' — no payload). */
  size: number;
  /** SHA-256 of the immutable stored payload, when one exists. */
  sha256?: string;
  kind: RunResourceKind;
  /** How the payload file is encoded on disk. */
  encoding: 'utf8' | 'base64';
  /** Store-owned classification: generated text summaries are durable memory;
   * captured JSON and image originals still consume their configured quotas. */
  spillQuotaExempt?: boolean;
  createdAt: number;
  producedBy: RunResourceProducer;
  /** Lineage of a resource the retired visual compaction saved (sidecar or PNG page). */
  archive?: import('./visualArchive').VisualArchiveResourceMetadata;
  /** Integrity checks performed through bounded run-resource reads. */
  verifications?: RunResourceVerification[];
  /**
   * Native MCP identity when the artifact originated on another server
   * (resource_link / embedded resource): where it can also be read directly.
   */
  origin?: { server: string; uri: string };
  readBy: RunResourceAccess[];
}

export interface RunResourceSettings {
  /** Master switch for auto-capturing tool results. Default true. */
  autoCaptureEnabled: boolean;
  /**
   * Text content items at or above this many characters are captured as run
   * resources; shorter ones ("file exists", small listings) stay inline only.
   */
  textThresholdChars: number;
  /** Optional capture/spill cap; durable conversation memory and original images are excluded. */
  maxResourceBytes: number;
  /** Optional capture/spill budget per conversation, excluding durable memory and original images. */
  maxConversationBytes: number;
  /**
   * When true, LARGE TEXT tool results are also replaced in the tool message
   * by a head-excerpt + resource-URI stub. Off by default: mutating text
   * results is lossy and can break flows that parse tool output — binary
   * items are always stubbed regardless (base64 in a message helps nobody).
   */
  replaceLargeTextWithStub: boolean;
  /**
   * Master switch for the tool result size limit (Settings → Running
   * and limits → Context management, issues #1226 and #1491). Off by default: results go to
   * the model whole.
   *
   * On: a result over the limit (see `toolResultLimitMode`) is stored as a run
   * resource and the model sees a head+tail preview carrying its URI.
   * Off: results stay inline EXCEPT one too large for the model's context
   * window (over half of it, see `resolveToolResultBound` in
   * `src/shared/toolResultLimit.ts`), which is still moved, with a note saying
   * why, so the run degrades instead of failing.
   *
   * Missing on a stored settings file ⇒ off, unless that file holds a custom
   * size someone picked (see `normalizeRunResourceSettings`).
   */
  toolResultTruncationEnabled: boolean;
  /**
   * How the byte limit is chosen while the switch is on (issue #1226):
   *  - 'auto': 16 KiB, growing with the model's context window to at
   *    most 64 KiB (see `autoToolResultBytes`). The full result stays readable
   *    through its run resource.
   *  - 'custom': `toolResultMaxBytes`.
   * Missing on a stored settings file that set `toolResultMaxBytes` by hand ⇒
   * treated as 'custom' when loaded (see `normalizeRunResourceSettings`).
   */
  toolResultLimitMode?: ToolResultLimitMode;
  /**
   * Tool-boundary bound (issue #251). Every tool result whose text form exceeds
   * EITHER of these limits is truncated to a head+tail preview and the full
   * content is spilled unconditionally to a run resource on the very turn it is
   * produced — so a 5 MB result never reaches the wire in full, even on the
   * first turn, and both ends of a long log survive. Set a limit to 0 to
   * disable that dimension of the bound. `toolResultMaxBytes` applies in
   * 'custom' mode only; the line limit applies whenever the switch is on.
   */
  toolResultMaxLines?: number; // default 0: no line limit
  toolResultMaxBytes?: number; // default 256 * 1024 (256 KiB)
  /**
   * Retention sweep (issue #251): spilled run resources older than this many
   * days are deleted on an hourly background sweep. 0 disables the sweep.
   */
  retentionAgeDays?: number; // default 7 (0 = disable)
}

export type ToolResultLimitMode = 'auto' | 'custom';

export const DEFAULT_TOOL_RESULT_MAX_LINES = 0;
export const DEFAULT_TOOL_RESULT_MAX_BYTES = 256 * 1024;

export const DEFAULT_RUN_RESOURCE_SETTINGS: RunResourceSettings = {
  autoCaptureEnabled: true,
  textThresholdChars: 8192,
  maxResourceBytes: 50 * 1024 * 1024,
  maxConversationBytes: 256 * 1024 * 1024,
  replaceLargeTextWithStub: false,
  toolResultTruncationEnabled: false,
  toolResultLimitMode: 'auto',
  toolResultMaxLines: DEFAULT_TOOL_RESULT_MAX_LINES,
  toolResultMaxBytes: DEFAULT_TOOL_RESULT_MAX_BYTES,
  retentionAgeDays: 7,
};
