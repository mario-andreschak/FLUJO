type JsonObject = Record<string, unknown>;

export const isObject = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const COMMENT = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const LAST_COMMA = /("(?:\\.|[^"\\])*")|,(?=\s*(?:[}\]]|$))/g;

/** Guides often show a part of the file, without the braces around it, and with remarks in it. */
export function jsonIn(block: string): JsonObject | undefined {
  const text = block.replace(COMMENT, '$1').replace(LAST_COMMA, '$1');
  for (const candidate of [text, `{${text}}`]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isObject(parsed)) return parsed;
    } catch { continue; }
  }
  return undefined;
}
