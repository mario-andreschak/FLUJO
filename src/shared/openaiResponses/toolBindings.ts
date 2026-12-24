import type { ProviderToolKind } from './providerTools';

export type BoundToolKind = 'function' | 'custom' | ProviderToolKind;

export interface BoundTool {
  kind: BoundToolKind;
  name: string;
  namespace?: string;
}

const CHAT_NAME_LIMIT = 64;

function sanitize(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, CHAT_NAME_LIMIT);
  return cleaned.length > 0 ? cleaned : 'tool';
}

function joinNamespace(namespace: string | undefined, name: string): string {
  if (!namespace) return name;
  return namespace.endsWith('__') || namespace.endsWith('_') ? `${namespace}${name}` : `${namespace}__${name}`;
}

/** An app may name a tool of its own like one its provider defines, so those are kept apart by their kind. */
function keyOf(tool: Partial<BoundTool> & { name: string }): string {
  const kind = tool.kind === 'function' || tool.kind === 'custom' ? '' : tool.kind ?? '';
  return `${kind}\u0000${tool.namespace ?? ''}\u0000${tool.name}`;
}

export class ToolBindings {
  private readonly byChatName = new Map<string, BoundTool>();
  private readonly byKey = new Map<string, string>();

  register(tool: BoundTool): string {
    const known = this.byKey.get(keyOf(tool));
    if (known) return known;
    const base = sanitize(joinNamespace(tool.namespace, tool.name));
    let chatName = base;
    for (let attempt = 2; this.byChatName.has(chatName); attempt++) {
      const suffix = `_${attempt}`;
      chatName = `${base.slice(0, CHAT_NAME_LIMIT - suffix.length)}${suffix}`;
    }
    this.byChatName.set(chatName, tool);
    this.byKey.set(keyOf(tool), chatName);
    return chatName;
  }

  chatNameFor(tool: Partial<BoundTool> & { name: string }): string {
    return this.byKey.get(keyOf(tool)) ?? sanitize(joinNamespace(tool.namespace, tool.name));
  }

  resolve(chatName: string): BoundTool {
    return this.byChatName.get(chatName) ?? { kind: 'function', name: chatName };
  }

  get size(): number {
    return this.byChatName.size;
  }
}

export function customToolInput(argumentsJson: string): string {
  try {
    const parsed: unknown = JSON.parse(argumentsJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const input = (parsed as { input?: unknown }).input;
      if (typeof input === 'string') return input;
    }
  } catch {
    return argumentsJson;
  }
  return argumentsJson;
}

export function customToolArguments(input: string): string {
  return JSON.stringify({ input });
}
