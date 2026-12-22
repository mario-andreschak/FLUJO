import type { ClientToolRelay } from './types';

interface StreamedUse {
  id: string;
  name: string;
  json: string;
}

/**
 * Groups the caller-tool calls Claude makes in one model step (docs/features/caller-tools.md).
 *
 * Claude Code may start a tool while the model is still writing the next call
 * of the same step. Each caller-tool handler therefore waits until the step's
 * message has ended, and the whole step is then announced to the relay, so all
 * of its calls reach the caller in one answer.
 */
export class ClaudeCallerToolSteps {
  private readonly streaming = new Map<string, StreamedUse>();
  private readonly byMessage = new Map<string, string[]>();
  private readonly seen = new Set<string>();
  private readonly ready = new Set<string>();
  private readonly waiting = new Map<string, Array<() => void>>();

  constructor(
    private readonly serverName: string,
    private readonly names: ReadonlySet<string>,
    private readonly relay: ClientToolRelay | undefined,
  ) {}

  /** The offered name of a caller tool from Claude's namespaced tool name, if it is one. */
  callerName(rawName: string): string | undefined {
    const prefix = `mcp__${this.serverName}__`;
    const name = rawName.startsWith(prefix) ? rawName.slice(prefix.length) : undefined;
    return name !== undefined && this.names.has(name) ? name : undefined;
  }

  blockStarted(messageKey: string, index: number, id: string, rawName: string): void {
    const name = this.callerName(rawName);
    if (!name) return;
    this.seen.add(id);
    this.streaming.set(`${messageKey}:${index}`, { id, name, json: '' });
    this.byMessage.set(messageKey, [...(this.byMessage.get(messageKey) ?? []), `${messageKey}:${index}`]);
  }

  argumentsDelta(messageKey: string, index: number, json: string): void {
    const use = this.streaming.get(`${messageKey}:${index}`);
    if (use) use.json += json;
  }

  messageStopped(messageKey: string): void {
    const keys = this.byMessage.get(messageKey);
    if (!keys) return;
    this.byMessage.delete(messageKey);
    const uses = keys.flatMap(key => {
      const use = this.streaming.get(key);
      this.streaming.delete(key);
      return use ? [use] : [];
    });
    this.relay?.announce?.(uses.map(use => ({ name: use.name, arguments: normalizedJson(use.json), providerCallId: use.id })));
    for (const use of uses) this.open(use.id);
  }

  /** A complete assistant frame: calls whose step was never streamed are ready once Claude has sent them. */
  assistantFrame(content: unknown): void {
    if (!Array.isArray(content)) return;
    for (const block of content as Array<{ type?: unknown; id?: unknown; name?: unknown }>) {
      if (block?.type !== 'tool_use' || typeof block.id !== 'string' || typeof block.name !== 'string') continue;
      if (this.callerName(block.name) && !this.seen.has(block.id)) this.open(block.id);
    }
  }

  /** Resolves once the step of this call has been announced, or when the run stops. */
  stepAnnounced(id: string, signal: AbortSignal): Promise<void> {
    if (this.ready.has(id) || signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { signal.removeEventListener('abort', done); resolve(); };
      signal.addEventListener('abort', done, { once: true });
      this.waiting.set(id, [...(this.waiting.get(id) ?? []), done]);
    });
  }

  /** The message loop has ended: nothing waits for a step any more. */
  close(): void {
    for (const id of [...this.waiting.keys()]) this.open(id);
  }

  private open(id: string): void {
    this.ready.add(id);
    const waiters = this.waiting.get(id);
    this.waiting.delete(id);
    for (const resume of waiters ?? []) resume();
  }
}

function normalizedJson(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json || '{}'));
  } catch {
    return json;
  }
}
