import type { A2APart } from '@/shared/types/a2a';

export function normalizeIncomingA2AParts(rawParts: unknown): A2APart[] {
  if (!Array.isArray(rawParts)) return [];
  const normalized: A2APart[] = [];
  for (const part of rawParts) {
    if (!part || typeof part !== 'object') continue;
    const record = part as Record<string, unknown>;
    const kind = record.kind ?? record.type;
    if ((kind === 'text' || kind === undefined) && typeof record.text === 'string') {
      normalized.push({
        kind: 'text',
        text: record.text,
        ...(record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
          ? { metadata: record.metadata as Record<string, unknown> }
          : {}),
      });
    } else if (kind === 'data' && record.data && typeof record.data === 'object' && !Array.isArray(record.data)) {
      normalized.push({
        kind: 'data',
        data: record.data as Record<string, unknown>,
        ...(record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
          ? { metadata: record.metadata as Record<string, unknown> }
          : {}),
      });
    }
  }
  return normalized;
}

export function extractTextFromA2AParts(parts: readonly A2APart[]): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.kind === 'text') {
      if (part.text.trim()) chunks.push(part.text);
    } else if (part.kind === 'data') {
      chunks.push(JSON.stringify(part.data));
    }
  }
  return chunks.join('\n\n').trim();
}
