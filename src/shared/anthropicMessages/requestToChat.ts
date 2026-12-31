import type OpenAI from 'openai';
import { ToolBindings } from '../openaiResponses/toolBindings';
import { demandedToolMessage, leftOutToolLabels, withLeftOutToolsNote, type LeftOutTool } from '../leftOutTools';
import {
  mustCallTool,
  runsOneModel,
  settingsWithoutEffect,
  withWordsForModel,
  type RequestedAnthropicThinking,
  type RequestedResponseFormat,
  type RequestedThinking,
} from '../requestSettings';
import { TOOL_ERROR_MARK, toolResultContentLabel } from '../toolResultLabels';
import { browserStateText, providerTools } from './providerTools';
import { MessagesRequestError, ThreadNotKeptError } from './wire';

type ChatMessage = OpenAI.ChatCompletionMessageParam;
type ChatFunctionTool = OpenAI.ChatCompletionFunctionTool;
type ChatUserPart = OpenAI.ChatCompletionContentPart;
type ChatToolCall = OpenAI.ChatCompletionMessageFunctionToolCall;
type JsonObject = Record<string, unknown>;

export interface TranslatedMessagesRequest {
  chat: {
    model: string;
    messages: ChatMessage[];
    stream: boolean;
    max_tokens?: number;
    temperature?: number;
    tools?: ChatFunctionTool[];
    requestedResponseFormat?: RequestedResponseFormat;
    requestedThinking?: RequestedThinking;
  };
  bindings: ToolBindings;
  /** The request's tools the model was not offered, by name. */
  ignoredTools: string[];
  /** The kinds of content blocks the model does not get. */
  ignoredBlocks: string[];
  /** The settings that change nothing here, by name. */
  ignoredSettings: string[];
  stopSequences: string[];
}

interface ConvertedBlocks {
  texts: string[];
  media: ChatUserPart[];
}

/** What reading the messages of one request needs and finds. */
interface Reading {
  bindings: ToolBindings;
  leftOutBlocks: LeftOutTool[];
}

const THINKING_BLOCKS: ReadonlySet<unknown> = new Set(['thinking', 'redacted_thinking']);
const EMPTY_OBJECT_SCHEMA = { type: 'object', properties: {} };
const TEXT_JOINER = '\n\n';
const SETTINGS: ReadonlySet<string> = new Set([
  'max_tokens', 'messages', 'model', 'output_config', 'stop_sequences', 'stream', 'system', 'temperature', 'thinking', 'tool_choice', 'tools',
]);
const OUTPUT_SETTINGS: ReadonlySet<string> = new Set(['effort', 'format']);
const THINKING_SETTINGS: ReadonlySet<string> = new Set(['type', 'budget_tokens']);
const TOOL_CHOICE_SETTINGS: ReadonlySet<string> = new Set(['type', 'name']);

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function refuseUnreadableSettings(body: JsonObject): void {
  const { max_tokens: maxTokens, temperature, stream, stop_sequences: stops } = body;
  const unreadable = [
    ['max_tokens', 'must be a positive integer', maxTokens ?? undefined, positiveInteger(maxTokens)],
    ['temperature', 'must be a number', temperature ?? undefined, finiteNumber(temperature)],
    ['stream', 'must be true or false', stream ?? undefined, typeof stream === 'boolean' ? stream : undefined],
    ['stop_sequences', 'must be an array of texts', stops ?? undefined, Array.isArray(stops) && stops.every(stop => text(stop)) ? stops : undefined],
  ].find(([, , sent, read]) => sent !== undefined && read === undefined);
  if (unreadable) throw new MessagesRequestError(`${unreadable[0]}: ${unreadable[1]}.`, String(unreadable[0]));
}

function blocksOf(content: unknown, param: string): unknown[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (Array.isArray(content)) return content;
  throw new MessagesRequestError(`${param}: content must be a string or an array of content blocks.`, param);
}

function imagePart(block: JsonObject, param: string): ChatUserPart {
  const source = isObject(block.source) ? block.source : undefined;
  if (source?.type === 'base64' && typeof source.data === 'string') {
    const mediaType = text(source.media_type) ?? 'image/png';
    return { type: 'image_url', image_url: { url: `data:${mediaType};base64,${source.data}` } };
  }
  if (source?.type === 'url' && typeof source.url === 'string') {
    return { type: 'image_url', image_url: { url: source.url } };
  }
  throw new MessagesRequestError(`${param}: FLUJO reads images sent as base64 or url sources only.`, param);
}

function decodeBase64Text(data: string, param: string): string {
  let bytes: string;
  try { bytes = atob(data); }
  catch { throw new MessagesRequestError(`${param}: must be valid base64 data.`, param); }
  return new TextDecoder().decode(Uint8Array.from(bytes, char => char.charCodeAt(0)));
}

function documentPart(block: JsonObject, param: string, converted: ConvertedBlocks, reading: Reading): void {
  const source = isObject(block.source) ? block.source : undefined;
  const title = text(block.title);
  const mediaType = text(source?.media_type);
  if (source?.type === 'base64' && typeof source.data === 'string' && mediaType === 'application/pdf') {
    converted.media.push({
      type: 'file',
      file: { file_data: `data:application/pdf;base64,${source.data}`, ...(title ? { filename: title } : {}) },
    });
    return;
  }
  if (source?.type === 'base64' && typeof source.data === 'string' && mediaType?.startsWith('text/')) {
    converted.texts.push(decodeBase64Text(source.data, `${param}.source.data`));
    return;
  }
  if (source?.type === 'url' && typeof source.url === 'string') {
    converted.media.push({ type: 'file', file: { file_data: source.url, filename: title ?? 'document.pdf' } });
    return;
  }
  if (source?.type === 'text' && typeof source.data === 'string') {
    converted.texts.push(title ? `${title}\n${source.data}` : source.data);
    return;
  }
  if (source?.type === 'content') {
    const inner = convertBlocks(source.content, `${param}.source.content`, reading);
    converted.texts.push(...inner.texts);
    converted.media.push(...inner.media);
    return;
  }
  throw new MessagesRequestError(`${param}: FLUJO reads documents sent as base64 PDF, PDF url, text or content sources.`, param);
}

function leaveOut({ type }: JsonObject, { leftOutBlocks }: Reading): void {
  if (!THINKING_BLOCKS.has(type)) leftOutBlocks.push({ type: text(type) ?? 'unknown' });
}

function convertBlocks(content: unknown, param: string, reading: Reading): ConvertedBlocks {
  const converted: ConvertedBlocks = { texts: [], media: [] };
  blocksOf(content, param).forEach((block, index) => {
    const where = `${param}[${index}]`;
    if (!isObject(block)) throw new MessagesRequestError(`${where}: each content block must be an object.`, where);
    switch (block.type) {
      case 'text':
        converted.texts.push(text(block.text) ?? '');
        return;
      case 'image':
        converted.media.push(imagePart(block, where));
        return;
      case 'document':
        documentPart(block, where, converted, reading);
        return;
      case 'tool_reference':
        converted.texts.push(`You can use the tool "${reading.bindings.chatNameFor({ name: text(block.tool_name) ?? '' })}" now.`);
        return;
      case 'search_result': {
        const inner = convertBlocks(block.content, `${where}.content`, reading);
        const heading = [text(block.title), text(block.source)].filter(Boolean).join(' - ');
        converted.texts.push([heading, ...inner.texts].filter(Boolean).join('\n'));
        return;
      }
      case 'browser_state':
        converted.texts.push(browserStateText(block));
        return;
      default:
        leaveOut(block, reading);
    }
  });
  return converted;
}

function userContent(converted: ConvertedBlocks): string | ChatUserPart[] {
  const joined = converted.texts.filter(value => value.length > 0).join(TEXT_JOINER);
  if (converted.media.length === 0) return joined;
  return [...(joined ? [{ type: 'text' as const, text: joined }] : []), ...converted.media];
}

function toolResultText(block: JsonObject, param: string, reading: Reading): { text: string; media: ChatUserPart[] } {
  const content = block.content;
  const converted = content === undefined || content === null ? { texts: [], media: [] } : convertBlocks(content, `${param}.content`, reading);
  const body = converted.texts.join(TEXT_JOINER);
  const value = body.length > 0 || converted.media.length === 0 ? body : '(image)';
  return { text: block.is_error === true ? `${TOOL_ERROR_MARK}${value}` : value, media: converted.media };
}

/**
 * A user message's tool_result blocks become tool messages. The pictures and
 * files of a result follow in one user message, each result's group headed by
 * the line that names its call, then the person's own blocks.
 */
function appendUser(messages: ChatMessage[], content: unknown, param: string, reading: Reading): void {
  const resultMedia: ChatUserPart[] = [];
  const ownBlocks: unknown[] = [];
  blocksOf(content, param).forEach((block, index) => {
    const where = `${param}[${index}]`;
    if (!isObject(block) || block.type !== 'tool_result') {
      ownBlocks.push(block);
      return;
    }
    const toolUseId = text(block.tool_use_id);
    if (!toolUseId) throw new MessagesRequestError(`${where}.tool_use_id: a tool_result block needs a tool_use_id.`, `${where}.tool_use_id`);
    const result = toolResultText(block, where, reading);
    messages.push({ role: 'tool', tool_call_id: toolUseId, content: result.text });
    if (result.media.length > 0) resultMedia.push({ type: 'text', text: toolResultContentLabel(toolUseId) }, ...result.media);
  });
  const own = convertBlocks(ownBlocks, param, reading);
  const hasOwn = own.media.length > 0 || own.texts.some(value => value.length > 0);
  if (resultMedia.length === 0) {
    if (hasOwn) messages.push({ role: 'user', content: userContent(own) });
    return;
  }
  const ownContent = hasOwn ? userContent(own) : [];
  const ownParts = typeof ownContent === 'string' ? [{ type: 'text' as const, text: ownContent }] : ownContent;
  messages.push({ role: 'user', content: [...resultMedia, ...ownParts] });
}

function appendAssistant(messages: ChatMessage[], content: unknown, param: string, reading: Reading): void {
  const texts: string[] = [];
  const toolCalls: ChatToolCall[] = [];
  blocksOf(content, param).forEach((block, index) => {
    const where = `${param}[${index}]`;
    if (!isObject(block)) throw new MessagesRequestError(`${where}: each content block must be an object.`, where);
    if (block.type === 'text') {
      texts.push(text(block.text) ?? '');
    } else if (block.type === 'tool_use') {
      const id = text(block.id);
      const name = text(block.name);
      if (!id || !name) throw new MessagesRequestError(`${where}: a tool_use block needs an id and a name.`, where);
      toolCalls.push({
        id,
        type: 'function',
        function: { name: reading.bindings.chatNameFor({ name, namespace: text(block.toolset_name) }), arguments: JSON.stringify(isObject(block.input) ? block.input : {}) },
      });
    } else {
      leaveOut(block, reading);
    }
  });
  const joined = texts.filter(value => value.length > 0).join(TEXT_JOINER);
  if (toolCalls.length > 0) {
    messages.push({ role: 'assistant', content: joined || null, tool_calls: toolCalls });
  } else if (joined) {
    messages.push({ role: 'assistant', content: joined });
  }
}

function appendSystem(messages: ChatMessage[], content: unknown, param: string, reading: Reading): void {
  const joined = convertBlocks(content, param, reading).texts.filter(value => value.length > 0).join(TEXT_JOINER);
  if (joined) messages.push({ role: 'system', content: joined });
}

function systemText(system: unknown, reading: Reading): string {
  if (system === undefined || system === null) return '';
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) return convertBlocks(system, 'system', reading).texts.filter(value => value.length > 0).join(TEXT_JOINER);
  throw new MessagesRequestError('system: must be a string or an array of text blocks.', 'system');
}

interface ConvertedTools {
  tools: ChatFunctionTool[];
  leftOut: LeftOutTool[];
}

function convertTools(tools: unknown, bindings: ToolBindings): ConvertedTools {
  const out: ChatFunctionTool[] = [];
  const leftOut: LeftOutTool[] = [];
  if (tools === undefined || tools === null) return { tools: out, leftOut };
  if (!Array.isArray(tools)) throw new MessagesRequestError('tools: must be an array.', 'tools');
  tools.forEach((tool, index) => {
    const param = `tools[${index}]`;
    if (!isObject(tool)) throw new MessagesRequestError(`${param}: each tool must be an object.`, param);
    const type = text(tool.type);
    if (type !== undefined && type !== 'custom') {
      const provided = providerTools(type, tool, param);
      leftOut.push(...provided.leftOut);
      for (const { name, toolset, description, parameters } of provided.offered) {
        out.push({ type: 'function', function: { name: bindings.register({ kind: 'function', name, namespace: toolset }), description, parameters } });
      }
      return;
    }
    const name = text(tool.name);
    if (!name) throw new MessagesRequestError(`${param}.name: a tool needs a name.`, `${param}.name`);
    const description = text(tool.description);
    out.push({
      type: 'function',
      function: {
        name: bindings.register({ kind: 'function', name }),
        ...(description ? { description } : {}),
        parameters: isObject(tool.input_schema) ? tool.input_schema : EMPTY_OBJECT_SCHEMA,
      },
    });
  });
  return { tools: out, leftOut };
}

/** Refuses a request that demands a tool the model cannot be given: any answer would pretend that tool had run. */
function refuseDemandedLeftOutTool(toolChoice: unknown, { tools, leftOut }: ConvertedTools): void {
  if (!isObject(toolChoice)) return;
  const demanded = toolChoice.type === 'any' ? (tools.length === 0 ? leftOut : [])
    : toolChoice.type === 'tool' ? leftOut.filter(({ name }) => name === toolChoice.name) : [];
  if (demanded.length > 0) throw new MessagesRequestError(`tool_choice: ${demandedToolMessage(leftOutToolLabels(demanded))}`, 'tool_choice');
}

/** The words for a model that must call a tool, and none when the request leaves it free. */
function demandedCall(toolChoice: unknown, tools: ChatFunctionTool[], bindings: ToolBindings): string[] {
  if (!isObject(toolChoice)) return [];
  if (toolChoice.type === 'any' && tools.length > 0) return [mustCallTool()];
  if (toolChoice.type !== 'tool') return [];
  const demanded = tools.find(tool => bindings.resolve(tool.function.name).name === toolChoice.name);
  if (!demanded) throw new MessagesRequestError('tool_choice: names a tool the request does not offer.', 'tool_choice');
  return [mustCallTool(demanded.function.name)];
}

function parseOutputConfig(
  value: unknown,
  isDirect: boolean,
): { effort?: string; responseFormat?: RequestedResponseFormat; ignored: string[] } {
  if (value === undefined || value === null) return { ignored: [] };
  if (!isObject(value)) return { ignored: ['output_config'] };
  if (!isDirect) return { ignored: settingsWithoutEffect(value, new Set(), 'output_config.') };

  const ignored: string[] = [];
  let effort: string | undefined;
  if (value.effort !== undefined && value.effort !== null) {
    effort = text(value.effort)?.trim();
    if (!effort) ignored.push('output_config.effort');
  }
  let responseFormat: RequestedResponseFormat | undefined;
  if (value.format !== undefined && value.format !== null) {
    if (!isObject(value.format)) {
      ignored.push('output_config.format');
    } else if (value.format.type === 'text') {
      responseFormat = undefined;
    } else if (isObject(value.format.schema)) {
      responseFormat = {
        type: 'json_schema',
        json_schema: {
          name: text(value.format.name)?.trim() || 'response',
          ...(typeof value.format.description === 'string' ? { description: value.format.description } : {}),
          ...(typeof value.format.strict === 'boolean' ? { strict: value.format.strict } : {}),
          schema: value.format.schema,
        },
      };
    } else if (value.format.type === 'json_object' || value.format.type === 'json_schema') {
      responseFormat = { type: 'json_object' };
    } else {
      ignored.push('output_config.format');
    }
  }
  ignored.push(...settingsWithoutEffect(value, OUTPUT_SETTINGS, 'output_config.'));
  return { effort, responseFormat, ignored };
}

function parseThinking(
  value: unknown,
  effort: string | undefined,
  isDirect: boolean,
): { requestedThinking?: RequestedThinking; ignored: string[] } {
  const effortOnly = isDirect && effort ? { kind: 'effort' as const, effort, param: 'output_config.effort' } : undefined;
  if (value === undefined || value === null) return { requestedThinking: effortOnly, ignored: [] };
  if (!isDirect || !isObject(value)) return { requestedThinking: effortOnly, ignored: ['thinking'] };

  const type = text(value.type);
  let thinking: RequestedAnthropicThinking | undefined;
  if (type === 'enabled') {
    const budget = positiveInteger(value.budget_tokens);
    if (budget !== undefined) thinking = { type: 'enabled', budget_tokens: budget };
  } else if (type === 'adaptive' || type === 'disabled') {
    thinking = { type };
  }
  if (!thinking) return { requestedThinking: effortOnly, ignored: ['thinking'] };

  return {
    requestedThinking: {
      kind: 'anthropic',
      thinking,
      thinkingParam: 'thinking',
      ...(effort ? { effort, effortParam: 'output_config.effort' } : {}),
    },
    ignored: settingsWithoutEffect(value, THINKING_SETTINGS, 'thinking.'),
  };
}

function toolsDisabled(toolChoice: unknown): boolean {
  return isObject(toolChoice) && toolChoice.type === 'none';
}

export function translateMessagesRequest(body: JsonObject): TranslatedMessagesRequest {
  refuseUnreadableSettings(body);
  const model = text(body.model)?.trim();
  if (!model) {
    throw new MessagesRequestError('model: is required. Use flow-<name>, model-<name> or policy/<name>, as listed by GET /v1/models.', 'model');
  }
  if (isObject(body.thread) && body.thread.type === 'continue') throw new ThreadNotKeptError();
  if (!Array.isArray(body.messages)) throw new MessagesRequestError('messages: must be an array of messages.', 'messages');

  const bindings = new ToolBindings();
  const converted = toolsDisabled(body.tool_choice) ? { tools: [], leftOut: [] } : convertTools(body.tools, bindings);
  refuseDemandedLeftOutTool(body.tool_choice, converted);
  const calls = demandedCall(body.tool_choice, converted.tools, bindings);
  const isDirect = runsOneModel(model);
  const { effort, responseFormat, ignored: ignoredOutput } = parseOutputConfig(body.output_config, isDirect);
  const { requestedThinking, ignored: ignoredThinking } = parseThinking(body.thinking, effort, isDirect);

  const reading: Reading = { bindings, leftOutBlocks: [] };
  const messages: ChatMessage[] = [];
  const system = systemText(body.system, reading);
  if (system) messages.push({ role: 'system', content: system });
  body.messages.forEach((message, index) => {
    const param = `messages[${index}]`;
    if (!isObject(message)) throw new MessagesRequestError(`${param}: each message must be an object.`, param);
    if (message.role === 'user') appendUser(messages, message.content, `${param}.content`, reading);
    else if (message.role === 'assistant') appendAssistant(messages, message.content, `${param}.content`, reading);
    else if (message.role === 'system') appendSystem(messages, message.content, `${param}.content`, reading);
    else throw new MessagesRequestError(`${param}.role: must be user, assistant or system.`, `${param}.role`);
  });
  if (!messages.some(message => message.role !== 'system')) {
    throw new MessagesRequestError('messages: at least one user message with content is required.', 'messages');
  }

  const ignoredTools = leftOutToolLabels(converted.leftOut);
  const maxTokens = positiveInteger(body.max_tokens);
  const temperature = finiteNumber(body.temperature);
  return {
    chat: {
      model,
      messages: withLeftOutToolsNote(
        isDirect ? withWordsForModel(messages, calls) : messages,
        ignoredTools,
      ),
      stream: body.stream === true,
      ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(converted.tools.length > 0 ? { tools: converted.tools } : {}),
      ...(isDirect && responseFormat ? { requestedResponseFormat: responseFormat } : {}),
      ...(isDirect && requestedThinking ? { requestedThinking } : {}),
    },
    bindings,
    ignoredTools,
    ignoredBlocks: leftOutToolLabels(reading.leftOutBlocks),
    ignoredSettings: [
      ...settingsWithoutEffect(body, SETTINGS),
      ...ignoredThinking,
      ...ignoredOutput,
      ...settingsWithoutEffect(body.tool_choice, TOOL_CHOICE_SETTINGS, 'tool_choice.'),
      ...(calls.length > 0 && !isDirect ? ['tool_choice'] : []),
    ],
    stopSequences: Array.isArray(body.stop_sequences) ? body.stop_sequences : [],
  };
}
