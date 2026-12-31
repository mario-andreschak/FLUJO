import type OpenAI from 'openai';
import { demandedToolMessage, leftOutToolLabels, withLeftOutToolsNote, type LeftOutTool } from '../leftOutTools';
import {
  mustCallTool,
  runsOneModel,
  settingsWithoutEffect,
  withWordsForModel,
  type RequestedResponseFormat,
  type RequestedThinking,
} from '../requestSettings';
import { providerCallOf, providerCallOutput, providerToolKind, providerToolName, providerToolSchema } from './providerTools';
import { customToolArguments, ToolBindings } from './toolBindings';
import { ResponsesRequestError, type ResponseEcho } from './wire';

type ChatMessage = OpenAI.ChatCompletionMessageParam;
type ChatFunctionTool = OpenAI.ChatCompletionFunctionTool;
type ChatUserPart = OpenAI.ChatCompletionContentPart;
type JsonObject = Record<string, unknown>;

/** Images from a run of tool outputs wait here until the run ends, then follow it as one user turn. */
interface ToolImages {
  parts: ChatUserPart[];
}

export interface TranslatedResponsesRequest {
  chat: {
    model: string;
    messages: ChatMessage[];
    stream: boolean;
    temperature?: number;
    max_tokens?: number;
    tools?: ChatFunctionTool[];
    requestedResponseFormat?: RequestedResponseFormat;
    requestedThinking?: RequestedThinking;
  };
  bindings: ToolBindings;
  echo: ResponseEcho;
  /**
   * The answer may carry the caller's tool calls: a model's, and a flow's when the caller offered tools (a flow run
   * with caller tools hands out only their calls, never its own steps).
   */
  exposesClientTools: boolean;
  /** The request's tools the model was not offered, by name. */
  ignoredTools: string[];
  /** The settings that change nothing here, by name. */
  ignoredSettings: string[];
  /** The person's answers to the approvals a Fleet run here asked for (`mcp_approval_response` items, #1954). */
  approvalResponses: ApprovalResponse[];
}

export interface ApprovalResponse {
  approvalRequestId: string;
  approve: boolean;
  reason?: string;
}

const SKIPPED_HISTORY_ITEMS = new Set([
  'reasoning', 'compaction', 'tool_search_call', 'web_search_call', 'file_search_call', 'image_generation_call', 'code_interpreter_call',
  'mcp_call', 'mcp_list_tools', 'mcp_approval_request',
]);
const EMPTY_OBJECT_SCHEMA = { type: 'object', properties: {} };
const FLOW_SETTINGS: ReadonlySet<string> = new Set([
  'input', 'instructions', 'max_output_tokens', 'metadata', 'model', 'previous_response_id',
  'stream', 'temperature', 'text', 'tool_choice', 'tools',
]);
const DIRECT_SETTINGS: ReadonlySet<string> = new Set([...FLOW_SETTINGS, 'reasoning']);
const REASONING_SETTINGS: ReadonlySet<string> = new Set(['effort']);
const TEXT_SETTINGS: ReadonlySet<string> = new Set(['format']);
const PLAIN_TEXT = { type: 'text' };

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

function invalid(param: string, message: string): ResponsesRequestError {
  return new ResponsesRequestError('invalid_request', message, param);
}

/** Without these the answer would be to another request than the app sent, so it hears why. */
function refuseWhatOnlyOpenAiKeeps(body: JsonObject): void {
  const [param, message] = isPresent(body.conversation)
    ? ['conversation', 'FLUJO does not support the conversation parameter. Send the conversation items in input.']
    : isPresent(body.prompt)
      ? ['prompt', 'FLUJO does not have the prompts saved at OpenAI. Send the text in instructions and input.']
      : body.background === true
        ? ['background', 'FLUJO does not answer in the background. Leave out background, and use stream for long answers.']
        : [];
  if (param && message) throw new ResponsesRequestError('unsupported_parameter', message, param);
}

function refuseUnreadableSettings(body: JsonObject): void {
  if (body.max_output_tokens !== undefined && body.max_output_tokens !== null
      && positiveInteger(body.max_output_tokens) === undefined) {
    throw invalid('max_output_tokens', 'max_output_tokens must be a positive integer.');
  }
  if (body.temperature !== undefined && body.temperature !== null
      && finiteNumber(body.temperature) === undefined) {
    throw invalid('temperature', 'temperature must be a number.');
  }
  if (body.stream !== undefined && body.stream !== null && typeof body.stream !== 'boolean') {
    throw invalid('stream', 'stream must be true or false.');
  }
  if (body.metadata !== undefined && body.metadata !== null
      && (!isObject(body.metadata) || Object.values(body.metadata).some(value => typeof value !== 'string'))) {
    throw invalid('metadata', 'metadata must be an object whose values are strings.');
  }
}

function parseTextFormat(value: unknown): { echoFormat: JsonObject; responseFormat: RequestedResponseFormat } | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) throw invalid('text', 'text must be an object.');
  if (value.format === undefined || value.format === null) return undefined;
  if (!isObject(value.format)) throw invalid('text.format', 'text.format must be an object.');
  const format = value.format;
  if (format.type === 'text') return undefined;
  if (format.type === 'json_object') {
    return { echoFormat: format, responseFormat: { type: 'json_object' } };
  }
  if (format.type !== 'json_schema') {
    throw invalid('text.format.type', 'text.format.type must be text, json_object or json_schema.');
  }
  const name = text(format.name)?.trim();
  if (!name) throw invalid('text.format.name', 'text.format.name must be a non-empty string.');
  if (!isObject(format.schema)) throw invalid('text.format.schema', 'text.format.schema must be a JSON Schema object.');
  if (format.strict !== undefined && format.strict !== null && typeof format.strict !== 'boolean') {
    throw invalid('text.format.strict', 'text.format.strict must be true or false.');
  }
  if (format.description !== undefined && format.description !== null && typeof format.description !== 'string') {
    throw invalid('text.format.description', 'text.format.description must be a string.');
  }
  return {
    echoFormat: format,
    responseFormat: {
      type: 'json_schema',
      json_schema: {
        name,
        ...(typeof format.description === 'string' ? { description: format.description } : {}),
        ...(typeof format.strict === 'boolean' ? { strict: format.strict } : {}),
        schema: format.schema,
      },
    },
  };
}

function parseReasoning(value: unknown): RequestedThinking | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) throw invalid('reasoning', 'reasoning must be an object.');
  if (value.effort === undefined || value.effort === null) return undefined;
  const effort = text(value.effort)?.trim();
  if (!effort) throw invalid('reasoning.effort', 'reasoning.effort must be a non-empty string.');
  return { kind: 'effort', effort, param: 'reasoning.effort' };
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function partsOf(content: unknown, param: string): unknown[] {
  if (typeof content === 'string') return [{ type: 'input_text', text: content }];
  if (Array.isArray(content)) return content;
  throw invalid(param, 'content must be a string or an array of content parts.');
}

function imageUrlOf(part: JsonObject, param: string): string {
  const value = part.image_url;
  const url = typeof value === 'string' ? value : isObject(value) ? text(value.url) : undefined;
  if (!url) {
    throw new ResponsesRequestError('unsupported_input_content',
      'Only input_image parts that carry an image_url are supported. file_id images cannot be read by FLUJO.', param);
  }
  return url;
}

function inputFilePart(part: JsonObject, param: string): ChatUserPart {
  const fileData = text(part.file_data);
  if (fileData) {
    const filename = text(part.filename);
    return { type: 'file', file: { file_data: fileData, ...(filename ? { filename } : {}) } };
  }
  if (part.file_id !== undefined) {
    throw new ResponsesRequestError('unsupported_input_content',
      'input_file with file_id is not supported. Send the file itself with file_data.', `${param}.file_id`);
  }
  if (part.file_url !== undefined) {
    throw new ResponsesRequestError('unsupported_input_content',
      'input_file with file_url is not supported. Send the file itself with file_data.', `${param}.file_url`);
  }
  throw invalid(`${param}.file_data`, 'input_file needs file_data.');
}

function convertContent(content: unknown, param: string): { text: string; parts: ChatUserPart[]; hasMedia: boolean } {
  const parts: ChatUserPart[] = [];
  const texts: string[] = [];
  let hasMedia = false;
  partsOf(content, param).forEach((part, index) => {
    const where = `${param}[${index}]`;
    if (!isObject(part)) throw invalid(where, 'Each content part must be an object.');
    const type = text(part.type);
    if (type === 'input_text' || type === 'output_text' || type === 'text') {
      const value = text(part.text) ?? '';
      texts.push(value);
      parts.push({ type: 'text', text: value });
    } else if (type === 'refusal') {
      const value = text(part.refusal) ?? '';
      texts.push(value);
      parts.push({ type: 'text', text: value });
    } else if (type === 'input_image') {
      hasMedia = true;
      const detail = text(part.detail);
      parts.push({
        type: 'image_url',
        image_url: { url: imageUrlOf(part, where), ...(detail === 'low' || detail === 'high' || detail === 'auto' ? { detail } : {}) },
      });
    } else if (type === 'input_file') {
      hasMedia = true;
      parts.push(inputFilePart(part, where));
    } else {
      throw new ResponsesRequestError('unsupported_input_content',
        `Content part type "${type ?? 'unknown'}" is not supported. FLUJO accepts input_text, output_text, refusal, input_image and input_file.`, where);
    }
  });
  return { text: texts.join('\n'), parts, hasMedia };
}

function userContent(content: unknown, param: string): string | ChatUserPart[] {
  const converted = convertContent(content, param);
  return converted.hasMedia ? converted.parts : converted.text;
}

function toolOutput(output: unknown, param: string): { text: string; images: ChatUserPart[] } {
  if (output === undefined || output === null) return { text: '', images: [] };
  if (typeof output === 'string') return { text: output, images: [] };
  if (Array.isArray(output)) {
    const converted = convertContent(output, param);
    return { text: converted.text, images: converted.parts.filter(part => part.type === 'image_url') };
  }
  return { text: JSON.stringify(output), images: [] };
}

function toolCallName(item: JsonObject, bindings: ToolBindings, param: string): string {
  const name = text(item.name);
  if (!name) throw invalid(`${param}.name`, 'A tool call item needs a name.');
  return bindings.chatNameFor({ name, namespace: text(item.namespace) });
}

function callIdOf(item: JsonObject, param: string): string {
  const callId = text(item.call_id);
  if (!callId) throw invalid(`${param}.call_id`, 'A tool call item needs a call_id.');
  return callId;
}

function appendToolCall(messages: ChatMessage[], id: string, name: string, args: string): void {
  const call = { id, type: 'function' as const, function: { name, arguments: args } };
  const last = messages[messages.length - 1];
  if (last?.role === 'assistant') {
    last.tool_calls = [...(last.tool_calls ?? []), call];
    return;
  }
  messages.push({ role: 'assistant', content: null, tool_calls: [call] });
}

function appendToolResult(messages: ChatMessage[], pending: ToolImages, callId: string, output: unknown, param: string): void {
  const result = toolOutput(output, `${param}.output`);
  messages.push({ role: 'tool', tool_call_id: callId, content: result.text.length > 0 || result.images.length === 0 ? result.text : '(image)' });
  if (result.images.length > 0) {
    pending.parts.push({ type: 'text', text: `Image returned by tool call ${callId}:` }, ...result.images);
  }
}

function flushToolImages(messages: ChatMessage[], pending: ToolImages): void {
  if (pending.parts.length === 0) return;
  messages.push({ role: 'user', content: pending.parts });
  pending.parts = [];
}

function appendMessage(messages: ChatMessage[], item: JsonObject, param: string): void {
  const role = text(item.role);
  if (role === 'user') {
    messages.push({ role: 'user', content: userContent(item.content, `${param}.content`) });
  } else if (role === 'assistant') {
    messages.push({ role: 'assistant', content: convertContent(item.content, `${param}.content`).text });
  } else if (role === 'system' || role === 'developer') {
    messages.push({ role: 'system', content: convertContent(item.content, `${param}.content`).text });
  } else {
    throw invalid(`${param}.role`, 'A message role must be user, assistant, system or developer.');
  }
}

function approvalResponseOf(item: JsonObject, param: string): ApprovalResponse {
  const approvalRequestId = text(item.approval_request_id);
  if (!approvalRequestId) throw invalid(`${param}.approval_request_id`, 'An mcp_approval_response needs an approval_request_id.');
  if (typeof item.approve !== 'boolean') throw invalid(`${param}.approve`, 'An mcp_approval_response needs approve: true or false.');
  const reason = text(item.reason);
  return { approvalRequestId, approve: item.approve, ...(reason ? { reason } : {}) };
}

function appendInputItem(
  messages: ChatMessage[], pending: ToolImages, item: unknown, bindings: ToolBindings, sink: ToolSink | undefined,
  approvals: ApprovalResponse[], param: string,
): void {
  if (!isObject(item)) throw invalid(param, 'Each input item must be an object.');
  const type = text(item.type) ?? (item.role === undefined ? undefined : 'message');
  if (type === 'function_call_output' || type === 'custom_tool_call_output') {
    appendToolResult(messages, pending, callIdOf(item, param), item.output, param);
    return;
  }
  if (type === 'mcp_approval_response') {
    approvals.push(approvalResponseOf(item, param));
    return;
  }
  const answered = providerCallOutput(item);
  if (answered) {
    appendToolResult(messages, pending, callIdOf({ call_id: answered.callId }, param), answered.output, param);
    return;
  }
  if (type && SKIPPED_HISTORY_ITEMS.has(type)) return;
  flushToolImages(messages, pending);
  const called = providerCallOf(item);
  if (called) {
    appendToolCall(messages, callIdOf(item, param), bindings.chatNameFor({ kind: called.kind, name: providerToolName(called.kind) }), called.argumentsJson);
    return;
  }
  switch (type) {
    case 'message':
      appendMessage(messages, item, param);
      return;
    case 'function_call':
      appendToolCall(messages, callIdOf(item, param), toolCallName(item, bindings, param), text(item.arguments) ?? '{}');
      return;
    case 'custom_tool_call':
      appendToolCall(messages, callIdOf(item, param), toolCallName(item, bindings, param), customToolArguments(text(item.input) ?? ''));
      return;
    case 'additional_tools':
    case 'tool_search_output':
      if (sink) convertTools(item.tools, bindings, sink, `${param}.tools`);
      return;
    default:
      throw new ResponsesRequestError('unsupported_input_item',
        `Input item type "${type ?? 'unknown'}" is not supported. FLUJO accepts messages, tool calls the app runs, their outputs and mcp_approval_response.`, param);
  }
}

function functionParameters(value: unknown): Record<string, unknown> {
  return isObject(value) ? value : EMPTY_OBJECT_SCHEMA;
}

function customToolSchema(tool: JsonObject): { description: string; parameters: Record<string, unknown> } {
  const format = isObject(tool.format) ? tool.format : undefined;
  const grammar = format && format.type === 'grammar' && typeof format.definition === 'string'
    ? `\n\nThe input must follow this ${text(format.syntax) ?? 'grammar'} grammar:\n${format.definition}`
    : '';
  return {
    description: `${text(tool.description) ?? ''}${grammar}`.trim(),
    parameters: {
      type: 'object',
      properties: { input: { type: 'string', description: 'The complete input for this tool, as plain text.' } },
      required: ['input'],
    },
  };
}

function registerTool(tool: JsonObject, namespace: string | undefined, bindings: ToolBindings, out: ChatFunctionTool[], param: string): void {
  const name = text(tool.name);
  if (!name) throw invalid(`${param}.name`, 'A tool needs a name.');
  if (tool.type === 'custom') {
    const schema = customToolSchema(tool);
    const chatName = bindings.register({ kind: 'custom', name, namespace });
    out.push({ type: 'function', function: { name: chatName, description: schema.description, parameters: schema.parameters } });
    return;
  }
  const chatName = bindings.register({ kind: 'function', name, namespace });
  out.push({
    type: 'function',
    function: {
      name: chatName,
      ...(text(tool.description) ? { description: text(tool.description) } : {}),
      parameters: functionParameters(tool.parameters),
    },
  });
}

interface ToolSink {
  tools: ChatFunctionTool[];
  leftOut: LeftOutTool[];
}

function convertTools(tools: unknown, bindings: ToolBindings, sink: ToolSink, listParam: string): void {
  const out = sink.tools;
  if (tools === undefined || tools === null) return;
  if (!Array.isArray(tools)) throw invalid(listParam, `${listParam} must be an array.`);
  tools.forEach((tool, index) => {
    const param = `${listParam}[${index}]`;
    if (!isObject(tool)) throw invalid(param, 'Each tool must be an object.');
    const type = text(tool.type);
    if (!type) throw invalid(`${param}.type`, 'A tool needs a type.');
    const providerKind = providerToolKind(tool);
    if (providerKind) {
      const name = bindings.register({ kind: providerKind, name: providerToolName(providerKind) });
      out.push({ type: 'function', function: { name, ...providerToolSchema(providerKind, tool) } });
    } else if (type === 'function' || type === 'custom') {
      registerTool(tool, undefined, bindings, out, param);
    } else if (type === 'namespace') {
      const namespace = text(tool.name);
      if (!namespace || !Array.isArray(tool.tools)) throw invalid(param, 'A namespace tool needs a name and a tools array.');
      tool.tools.forEach((child, childIndex) => {
        const childParam = `${param}.tools[${childIndex}]`;
        if (!isObject(child) || (child.type !== 'function' && child.type !== 'custom')) {
          throw invalid(childParam, 'A namespace may contain function and custom tools.');
        }
        registerTool(child, namespace, bindings, out, childParam);
      });
    } else {
      sink.leftOut.push({ type, name: text(tool.server_label) ?? (isObject(tool.environment) ? text(tool.environment.type) : undefined) });
    }
  });
}

function leftOutToolsNamedBy(choice: unknown, leftOut: LeftOutTool[]): LeftOutTool[] {
  const wanted = isObject(choice) ? text(choice.type) : undefined;
  return leftOut.filter(({ type }) => wanted !== undefined && (type.startsWith(wanted) || wanted.startsWith(type)));
}

/** The left-out tools behind the `tools` of an `allowed_tools` choice, when it allows nothing else. */
function onlyLeftOutToolsAllowed(allowed: unknown, leftOut: LeftOutTool[]): LeftOutTool[] {
  const named = Array.isArray(allowed) ? allowed.map(choice => leftOutToolsNamedBy(choice, leftOut)) : [];
  return named.every(tools => tools.length > 0) ? named.flat() : [];
}

/** Refuses a request that demands a tool the model cannot be given: any answer would pretend that tool had run. */
function refuseDemandedLeftOutTool(toolChoice: unknown, { tools, leftOut }: ToolSink): void {
  const choice = isObject(toolChoice) ? toolChoice : {};
  const demanded = toolChoice === 'required' || choice.mode === 'required'
    ? (tools.length === 0 ? leftOut : onlyLeftOutToolsAllowed(choice.tools, leftOut))
    : leftOutToolsNamedBy(choice, leftOut);
  if (demanded.length > 0) throw new ResponsesRequestError('unsupported_tool_type', demandedToolMessage(leftOutToolLabels(demanded)), 'tool_choice');
}

function offeredTool(choice: JsonObject, tools: ChatFunctionTool[], bindings: ToolBindings): ChatFunctionTool | undefined {
  const kind = providerToolKind(choice);
  const name = text(choice.name) ?? (kind ? providerToolName(kind) : undefined);
  if (!name) return undefined;
  const chatName = bindings.chatNameFor({ kind, name, namespace: text(choice.namespace) });
  return tools.find(tool => tool.function.name === chatName);
}

/** The tools a request lets the model use, and the words for a model that must call one. */
function chosenTools(choice: unknown, tools: ChatFunctionTool[], bindings: ToolBindings): { tools: ChatFunctionTool[]; calls: string[] } {
  if (!isPresent(choice) || choice === 'auto' || choice === 'none') return { tools, calls: [] };
  if (choice === 'required') return { tools, calls: tools.length > 0 ? [mustCallTool()] : [] };
  if (isObject(choice) && choice.type === 'allowed_tools' && Array.isArray(choice.tools)) {
    const allowed = choice.tools.map(tool => (isObject(tool) ? offeredTool(tool, tools, bindings) : undefined));
    const kept = tools.filter(tool => allowed.includes(tool));
    return { tools: kept, calls: choice.mode === 'required' && kept.length > 0 ? [mustCallTool()] : [] };
  }
  const demanded = isObject(choice) ? offeredTool(choice, tools, bindings) : undefined;
  if (!demanded) throw invalid('tool_choice', 'tool_choice names a tool the request does not offer.');
  return { tools, calls: [mustCallTool(demanded.function.name)] };
}

function echoOf(body: JsonObject, instructions: string | undefined, format: JsonObject, effort?: string): ResponseEcho {
  const metadata: Record<string, string> = {};
  if (isObject(body.metadata)) {
    for (const [key, value] of Object.entries(body.metadata)) if (typeof value === 'string') metadata[key] = value;
  }
  return {
    instructions: instructions ?? null,
    parallelToolCalls: true,
    toolChoice: body.tool_choice ?? 'auto',
    temperature: finiteNumber(body.temperature) ?? null,
    topP: null,
    maxOutputTokens: positiveInteger(body.max_output_tokens) ?? null,
    metadata,
    reasoning: { effort: effort ?? null, summary: null },
    text: { format },
    user: null,
  };
}

export function translateResponsesRequest(body: JsonObject): TranslatedResponsesRequest {
  refuseWhatOnlyOpenAiKeeps(body);
  refuseUnreadableSettings(body);
  const model = text(body.model)?.trim();
  if (!model) throw invalid('model', 'model is required. Use flow-<name>, model-<name> or policy/<name>, as listed by GET /v1/models.');
  const instructions = text(body.instructions);
  if (body.instructions !== undefined && body.instructions !== null && instructions === undefined) {
    throw invalid('instructions', 'instructions must be a string.');
  }
  if (body.input === undefined || body.input === null) {
    if (!instructions) throw invalid('input', 'input is required.');
  } else if (typeof body.input !== 'string' && !Array.isArray(body.input)) {
    throw invalid('input', 'input must be a string or an array of input items.');
  }

  const bindings = new ToolBindings();
  const converted: ToolSink = { tools: [], leftOut: [] };
  const sink = body.tool_choice === 'none' ? undefined : converted;
  if (sink) convertTools(body.tools, bindings, sink, 'tools');

  const messages: ChatMessage[] = [];
  const approvalResponses: ApprovalResponse[] = [];
  if (instructions) messages.push({ role: 'system', content: instructions });
  if (typeof body.input === 'string') {
    messages.push({ role: 'user', content: body.input });
  } else if (Array.isArray(body.input)) {
    const pending: ToolImages = { parts: [] };
    body.input.forEach((item, index) => appendInputItem(messages, pending, item, bindings, sink, approvalResponses, `input[${index}]`));
    flushToolImages(messages, pending);
  }
  if (messages.length === 0 && approvalResponses.length === 0) throw invalid('input', 'input produced no messages.');
  refuseDemandedLeftOutTool(body.tool_choice, converted);
  const { tools, calls } = chosenTools(body.tool_choice, converted.tools, bindings);
  const isDirect = runsOneModel(model);
  const parsedFormat = parseTextFormat(body.text);
  const requestedThinking = parseReasoning(body.reasoning);
  const ignoredTools = leftOutToolLabels(converted.leftOut);

  const temperature = finiteNumber(body.temperature);
  const maxTokens = positiveInteger(body.max_output_tokens);
  return {
    chat: {
      model,
      messages: withLeftOutToolsNote(
        isDirect ? withWordsForModel(messages, calls) : messages,
        ignoredTools,
      ),
      stream: body.stream === true,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(isDirect && parsedFormat ? { requestedResponseFormat: parsedFormat.responseFormat } : {}),
      ...(isDirect && requestedThinking ? { requestedThinking } : {}),
    },
    bindings,
    echo: echoOf(
      body,
      instructions,
      isDirect && parsedFormat ? parsedFormat.echoFormat : PLAIN_TEXT,
      isDirect && requestedThinking?.kind === 'effort' ? requestedThinking.effort : undefined,
    ),
    exposesClientTools: isDirect || converted.tools.length > 0,
    ignoredTools,
    ignoredSettings: [
      ...settingsWithoutEffect(body, isDirect ? DIRECT_SETTINGS : FLOW_SETTINGS),
      ...(isDirect ? settingsWithoutEffect(body.reasoning, REASONING_SETTINGS, 'reasoning.') : []),
      ...settingsWithoutEffect(body.text, TEXT_SETTINGS, 'text.'),
      ...(parsedFormat && !isDirect ? ['text.format'] : []),
      ...(calls.length > 0 && !isDirect ? ['tool_choice'] : []),
    ],
    approvalResponses,
  };
}
