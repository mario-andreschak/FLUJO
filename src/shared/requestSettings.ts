import type OpenAI from 'openai';

type JsonObject = Record<string, unknown>;

/** The form a request wants its answer in, as a Chat Completions request writes it. */
export type AnswerFormat = OpenAI.ResponseFormatText | OpenAI.ResponseFormatJSONObject | OpenAI.ResponseFormatJSONSchema;

export function runsOneModel(modelId: string): boolean {
  return modelId.startsWith('model-') || modelId.startsWith('policy/');
}

/** The settings of a request that change nothing here, by name, so the app can be told. */
export function settingsWithoutEffect(settings: unknown, supported: ReadonlySet<string>, prefix = ''): string[] {
  if (typeof settings !== 'object' || settings === null) return [];
  return Object.entries(settings as JsonObject)
    .filter(([name, value]) => value !== undefined && value !== null && !supported.has(name))
    .map(([name]) => `${prefix}${name}`);
}

export function mustCallTool(name?: string): string {
  return name ? `Answer with a call of your tool ${name}, not with text.` : 'Answer with a call of one of your tools, not with text.';
}

const isSchema = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** JSON of this schema, or any JSON object when the request has none. */
export function jsonFormat(schema: unknown, isStrict: boolean): AnswerFormat {
  return isSchema(schema)
    ? { type: 'json_schema', json_schema: { name: 'answer', strict: isStrict, schema } }
    : { type: 'json_object' };
}

function schemaOf(format: AnswerFormat): JsonObject | undefined {
  const schema = format.type === 'json_schema' ? format.json_schema?.schema : undefined;
  return isSchema(schema) ? schema : undefined;
}

/** The schema the answer has to follow to the letter. */
export function strictSchemaOf(format: AnswerFormat | null | undefined): JsonObject | undefined {
  return format?.type === 'json_schema' && format.json_schema?.strict === true ? schemaOf(format) : undefined;
}

export function wordsForFormat(format: AnswerFormat | null | undefined): string[] {
  if (format?.type !== 'json_object' && format?.type !== 'json_schema') return [];
  const schema = schemaOf(format);
  return ['Write your answer as JSON only, with no other text and no code fence around it. '
    + (schema ? `It must match this JSON Schema:\n${JSON.stringify(schema)}` : 'It must be one JSON object.')];
}

/** Says to the model what the request asks of its answer: every model understands words, few providers have a setting. */
export function withWordsForModel(messages: OpenAI.ChatCompletionMessageParam[], words: readonly string[]): OpenAI.ChatCompletionMessageParam[] {
  if (words.length === 0 || messages.length === 0) return messages;
  const note = words.join('\n\n');
  const [first, ...rest] = messages;
  if (first.role === 'system' && typeof first.content === 'string') return [{ ...first, content: `${first.content}\n\n${note}` }, ...rest];
  return [{ role: 'system', content: note }, ...messages];
}
