import type OpenAI from 'openai';

type JsonObject = Record<string, unknown>;

export interface RequestedJsonSchema {
  name: string;
  description?: string;
  strict?: boolean;
  schema: JsonObject;
}

export type RequestedResponseFormat =
  | { type: 'json_object' }
  | { type: 'json_schema'; json_schema: RequestedJsonSchema };

export type RequestedAnthropicThinking =
  | { type: 'enabled'; budget_tokens: number }
  | { type: 'adaptive' }
  | { type: 'disabled' };

export type RequestedThinking =
  | { kind: 'effort'; effort: string; param: string }
  | {
      kind: 'anthropic';
      thinking: RequestedAnthropicThinking;
      effort?: string;
      thinkingParam?: string;
      effortParam?: string;
    };

export function ignoredParamsOfThinking(thinking: RequestedThinking): string[] {
  if (thinking.kind === 'effort') return [thinking.param];
  return [
    ...(thinking.thinkingParam ? [thinking.thinkingParam] : []),
    ...(thinking.effortParam ? [thinking.effortParam] : []),
  ];
}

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

export function mustAnswerInJson(schema?: JsonObject): string {
  return 'Write your answer as JSON only, with no other text and no code fence around it. '
    + (schema ? `It must match this JSON Schema:\n${JSON.stringify(schema)}` : 'It must be one JSON object.');
}

/** Says to the model what the request asks of its answer: every model understands words, few providers have a setting. */
export function withWordsForModel(messages: OpenAI.ChatCompletionMessageParam[], words: readonly string[]): OpenAI.ChatCompletionMessageParam[] {
  if (words.length === 0 || messages.length === 0) return messages;
  const note = words.join('\n\n');
  const [first, ...rest] = messages;
  if (first.role === 'system' && typeof first.content === 'string') return [{ ...first, content: `${first.content}\n\n${note}` }, ...rest];
  return [{ role: 'system', content: note }, ...messages];
}
