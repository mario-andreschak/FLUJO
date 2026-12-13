import { useCallback, useSyncExternalStore } from 'react';

/**
 * What a still-running tool call has reported so far (MCP progress messages,
 * e.g. a long command's output), kept per tool call id so its card can show
 * it live. Progress is never saved, so this lives only in the browser.
 */
export interface LiveToolOutput {
  /** The newest part of the output, at most MAX_OUTPUT_CHARS long. */
  text: string;
  /** Which tool reported it, e.g. `run_tool_script › bash.run`. */
  name: string;
  receivedAt: number;
}

const MAX_OUTPUT_CHARS = 4_000;
const MAX_TRACKED_CALLS = 64;
const NOTIFY_INTERVAL_MS = 250;
const STATUS_LINE = /^\[[^\n]*\]$/;

export interface ToolProgressMessage {
  toolCallId: string;
  name: string;
  message?: string;
}

function appendOutput(previous: string, message: string): string {
  const lines = previous.split('\n');
  const last = lines.at(-1) ?? '';
  let combined: string;
  if (STATUS_LINE.test(last) && STATUS_LINE.test(message.trim())) {
    lines[lines.length - 1] = message.trim();
    combined = lines.join('\n');
  } else {
    combined = previous && !previous.endsWith('\n') ? `${previous}\n${message}` : `${previous}${message}`;
  }
  return combined.length > MAX_OUTPUT_CHARS ? combined.slice(combined.length - MAX_OUTPUT_CHARS) : combined;
}

export class LiveToolOutputStore {
  private readonly outputs = new Map<string, LiveToolOutput>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly now: () => number = Date.now) {}

  record(event: ToolProgressMessage): void {
    if (!event.toolCallId) return;
    const previous = this.outputs.get(event.toolCallId);
    const message = event.message ?? '';
    this.outputs.delete(event.toolCallId);
    this.outputs.set(event.toolCallId, {
      text: message ? appendOutput(previous?.text ?? '', message) : previous?.text ?? '',
      name: event.name,
      receivedAt: this.now(),
    });
    while (this.outputs.size > MAX_TRACKED_CALLS) {
      const oldest = this.outputs.keys().next().value as string;
      this.outputs.delete(oldest);
      this.notifySoon(oldest);
    }
    this.notifySoon(event.toolCallId);
  }

  get(toolCallId: string): LiveToolOutput | undefined {
    return this.outputs.get(toolCallId);
  }

  clear(): void {
    const ids = [...this.outputs.keys()];
    this.outputs.clear();
    for (const id of ids) this.notifySoon(id);
  }

  subscribe(toolCallId: string, listener: () => void): () => void {
    let set = this.listeners.get(toolCallId);
    if (!set) {
      set = new Set();
      this.listeners.set(toolCallId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(toolCallId);
    };
  }

  private notifySoon(toolCallId: string): void {
    if (this.pending.has(toolCallId) || !this.listeners.has(toolCallId)) return;
    this.pending.set(toolCallId, setTimeout(() => {
      this.pending.delete(toolCallId);
      for (const listener of this.listeners.get(toolCallId) ?? []) listener();
    }, NOTIFY_INTERVAL_MS));
  }
}

export const liveToolOutput = new LiveToolOutputStore();

export function useLiveToolOutput(toolCallId: string | undefined): LiveToolOutput | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (toolCallId ? liveToolOutput.subscribe(toolCallId, listener) : () => undefined),
    [toolCallId],
  );
  const read = () => (toolCallId ? liveToolOutput.get(toolCallId) : undefined);
  return useSyncExternalStore(subscribe, read, () => undefined);
}

/** The last `count` non-empty lines, for a compact live view. */
export function lastLines(text: string, count: number): string {
  return text.split(/\r?\n/).filter((line) => line.trim()).slice(-count).join('\n');
}
