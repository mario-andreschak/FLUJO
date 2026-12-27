/**
 * The text a model reads for an MCP tool result (#1863).
 *
 * FLUJO saves a tool result as `JSON.stringify(CallToolResult)` because the
 * chat screen and MCP App cards need the whole envelope. Sent to a model as
 * is, that escapes the tool's own text a second time and repeats it in
 * `structuredContent`. The model gets the content blocks instead: text as
 * written, other blocks as compact JSON, `structuredContent` only when it adds
 * something, and `_meta` (protocol plumbing) not at all.
 */

type ContentBlock = { type: string } & Record<string, unknown>;

interface ToolResultEnvelope {
  content: ContentBlock[];
  structuredContent?: unknown;
  isError?: unknown;
}

function asEnvelope(value: unknown): ToolResultEnvelope | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const content = (value as { content?: unknown }).content;
  if (!Array.isArray(content) || content.length === 0) return undefined;
  const blocksAreTyped = content.every(block =>
    Boolean(block) && typeof block === 'object' && typeof (block as { type?: unknown }).type === 'string');
  return blocksAreTyped ? value as ToolResultEnvelope : undefined;
}

function textOf(block: ContentBlock): string | undefined {
  return block.type === 'text' && typeof block.text === 'string' ? block.text : undefined;
}

function repeatsStructured(text: string, structured: unknown): boolean {
  const compact = JSON.stringify(structured);
  if (text === compact || text === JSON.stringify(structured, null, 2)) return true;
  const start = text.trimStart()[0];
  if (start !== '{' && start !== '[') return false;
  try {
    return JSON.stringify(JSON.parse(text)) === compact;
  } catch {
    return false;
  }
}

/** Model text for a CallToolResult-shaped value, or undefined for anything else. */
export function modelTextOfToolResult(value: unknown): string | undefined {
  const envelope = asEnvelope(value);
  if (!envelope) return undefined;
  const texts = envelope.content.map(textOf);
  const parts = envelope.content.map((block, index) => texts[index] ?? JSON.stringify(block));
  const structured = envelope.structuredContent;
  if (structured !== undefined && structured !== null
    && !texts.some(text => text !== undefined && repeatsStructured(text, structured))) {
    parts.push(JSON.stringify(structured));
  }
  const text = parts.join('\n');
  return envelope.isError === true && !/^error\b/i.test(text) ? `Error: ${text}` : text;
}

/** Model text for a saved tool message; text that is not a saved CallToolResult is returned unchanged. */
export function toolResultModelText(saved: string): string {
  if (!saved.startsWith('{') || !saved.includes('"content":[')) return saved;
  let parsed: unknown;
  try {
    parsed = JSON.parse(saved);
  } catch {
    return saved;
  }
  return modelTextOfToolResult(parsed) ?? saved;
}

/** What a tool of FLUJO's own returned, as it is saved: words as written, everything else as JSON. */
export function savedToolResult(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? 'null';
}
