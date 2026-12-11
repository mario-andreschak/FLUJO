import { jsonSchemaNodeToZod } from '@/backend/services/model/adapters/jsonSchemaToZod';

/**
 * Checks a helper's answer against the JSON Schema its caller asked for
 * (#1706), and words the follow-up that asks again in the same conversation.
 */

export const MAX_SCHEMA_ATTEMPTS = 5;

export type SchemaCheck = { ok: true; json: unknown } | { ok: false; reasons: string[] };

/** The JSON inside an answer: the whole text, a fenced block, or the outermost object or list. */
export function extractJson(text: string): { found: true; value: unknown } | { found: false } {
  const candidates: string[] = [];
  const trimmed = text.trim();
  if (trimmed) candidates.push(trimmed);
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  for (const [open, close] of [['{', '}'], ['[', ']']] as const) {
    const first = text.indexOf(open);
    const last = text.lastIndexOf(close);
    if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  }
  for (const candidate of candidates) {
    try { return { found: true, value: JSON.parse(candidate) }; } catch { /* try the next shape */ }
  }
  return { found: false };
}

export function checkAgainstSchema(text: string | undefined, schema: Record<string, unknown>): SchemaCheck {
  const extracted = extractJson(text ?? '');
  if (!extracted.found) return { ok: false, reasons: ['The answer is not JSON.'] };
  let validator;
  try {
    validator = jsonSchemaNodeToZod(schema);
  } catch (error) {
    return { ok: false, reasons: [`The schema cannot be checked: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const parsed = validator.safeParse(extracted.value);
  if (parsed.success) return { ok: true, json: extracted.value };
  const reasons = parsed.error.issues.slice(0, 10).map((issue) => {
    const where = issue.path.length ? issue.path.join('.') : 'the answer';
    return `${where}: ${issue.message}`;
  });
  return { ok: false, reasons: reasons.length ? reasons : ['The answer does not match the schema.'] };
}

export function schemaRetryPrompt(reasons: readonly string[], schema: Record<string, unknown>): string {
  return `Your last answer did not match the required JSON Schema:\n${reasons.map((reason) => `- ${reason}`).join('\n')}\n\n`
    + `Reply again with only a JSON value that matches this schema, with no other text around it:\n${JSON.stringify(schema)}`;
}
