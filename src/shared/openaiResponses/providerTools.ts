import { TOOL_ERROR_MARK } from '@/shared/toolResultLabels';
import { isRecord } from '@/shared/utils/records';
import type { ProviderToolCallOutputItem, ResponseItemStatus } from './wire';

/** The tools OpenAI defines and the calling app runs: sent without a schema, called and answered with items of their own (#1980). */
export type ProviderToolKind = 'shell' | 'local_shell' | 'apply_patch' | 'computer' | 'computer_use_preview';

type JsonObject = Record<string, unknown>;

interface ProviderTool {
  chatName: string;
  callType: ProviderToolCallOutputItem['type'];
  description(tool: JsonObject): string;
  parameters: JsonObject;
  /** The model's arguments as the fields of the call item. */
  toCall(input: JsonObject): JsonObject;
  /** The fields of a call item as the arguments the model gave. */
  toArguments(item: JsonObject): unknown;
}

const NUMBER = { type: 'number' };
const POINT = { type: 'object', properties: { x: NUMBER, y: NUMBER }, required: ['x', 'y'] };
const KEYS = { type: 'array', items: { type: 'string' }, description: 'keypress: the keys to press together. Mouse actions: the keys to hold meanwhile.' };
const COMPUTER_ACTION = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['click', 'double_click', 'drag', 'keypress', 'move', 'screenshot', 'scroll', 'type', 'wait'] },
    x: { type: 'number', description: 'click, double_click, move and scroll: pixels from the left edge of the screenshot.' },
    y: { type: 'number', description: 'click, double_click, move and scroll: pixels from the top edge of the screenshot.' },
    button: { type: 'string', enum: ['left', 'right', 'wheel', 'back', 'forward'], description: 'click: the mouse button.' },
    keys: KEYS,
    path: { type: 'array', items: POINT, description: 'drag: the points to drag through, in order.' },
    scroll_x: { type: 'number', description: 'scroll: pixels to scroll to the right.' },
    scroll_y: { type: 'number', description: 'scroll: pixels to scroll down.' },
    text: { type: 'string', description: 'type: the text to type.' },
  },
  required: ['type'],
};
const ACTION_DEFAULTS: Record<string, JsonObject> = {
  click: { button: 'left' }, double_click: { keys: null }, scroll: { scroll_x: 0, scroll_y: 0 },
};
const COMPUTER_DESCRIPTION = 'Controls the computer of the app you work for with mouse and keyboard, and returns a screenshot. Start with a screenshot action to see the screen.';

function parsed(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** A list a model gave, also when it gave the list as JSON text or only its single entry. */
function listOf(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? parsed(value) : value;
  if (Array.isArray(list)) return list;
  return [isRecord(list) ? list : value];
}

function texts(value: unknown): string[] {
  return listOf(value).filter((entry): entry is string => typeof entry === 'string');
}

/** A number a model gave, also when it gave it as text. */
function numberOrNull(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

function withoutEmpty(value: unknown): JsonObject {
  return isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null && entry !== undefined)) : {};
}

const PIXEL_FIELDS = ['x', 'y', 'scroll_x', 'scroll_y'];

function withPixelNumbers(value: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, PIXEL_FIELDS.includes(key) ? numberOrNull(entry) ?? entry : entry]));
}

/** The keys to press together, also when a model joined them, such as "ctrl+c". */
function keyList(value: unknown): string[] {
  return texts(value).flatMap(keys => keys.split(/\+(?=.)/)).filter(Boolean);
}

function computerAction(value: unknown): JsonObject {
  const action = isRecord(value) ? value : {};
  if (typeof action.type !== 'string') return { type: 'screenshot' };
  return {
    ...ACTION_DEFAULTS[action.type],
    ...withPixelNumbers(action),
    ...(action.keys ? { keys: keyList(action.keys) } : {}),
    ...(action.path ? { path: listOf(action.path).map(point => isRecord(point) ? withPixelNumbers(point) : point) } : {}),
  };
}

function skillsText(tool: JsonObject): string {
  const skills = isRecord(tool.environment) && Array.isArray(tool.environment.skills) ? tool.environment.skills.filter(isRecord) : [];
  if (skills.length === 0) return '';
  return `\n\nSkills on that computer (read SKILL.md in the folder before you use one):\n${skills.map(skill => `- ${skill.name}: ${skill.description} (${skill.path})`).join('\n')}`;
}

const PROVIDER_TOOLS: Record<ProviderToolKind, ProviderTool> = {
  shell: {
    chatName: 'shell',
    callType: 'shell_call',
    description: tool => `Runs shell commands on the computer of the app you work for and returns the output and exit code of each. Use commands that need no input.${skillsText(tool)}`,
    parameters: {
      type: 'object',
      properties: {
        commands: { type: 'array', items: { type: 'string' }, description: 'The commands to run, in order.' },
        timeout_ms: { type: 'number', description: 'The longest time the commands may run, in milliseconds.' },
        max_output_length: { type: 'number', description: 'The most characters of output to return.' },
      },
      required: ['commands'],
    },
    toCall: input => ({
      action: { commands: texts(input.commands ?? (typeof input.command === 'string' ? input.command : undefined)), timeout_ms: numberOrNull(input.timeout_ms), max_output_length: numberOrNull(input.max_output_length) },
      environment: { type: 'local' },
    }),
    toArguments: item => withoutEmpty(item.action),
  },
  local_shell: {
    chatName: 'local_shell',
    callType: 'local_shell_call',
    description: () => 'Runs one command on the computer of the app you work for and returns its output.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'array', items: { type: 'string' }, description: 'The program and its arguments, such as ["bash", "-lc", "ls | wc -l"].' },
        working_directory: { type: 'string', description: 'The folder to run the command in.' },
        env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Environment variables to set for the command.' },
        timeout_ms: { type: 'number', description: 'The longest time the command may run, in milliseconds.' },
        user: { type: 'string', description: 'The user to run the command as.' },
      },
      required: ['command'],
    },
    toCall: ({ command, env, timeout_ms, working_directory, user }) => ({
      action: {
        type: 'exec',
        command: typeof command === 'string' && !Array.isArray(parsed(command)) ? ['bash', '-lc', command] : texts(command),
        env: isRecord(env) ? env : {},
        timeout_ms: numberOrNull(timeout_ms),
        working_directory: typeof working_directory === 'string' ? working_directory : null,
        user: typeof user === 'string' ? user : null,
      },
    }),
    toArguments: item => {
      const { type: _type, ...action } = withoutEmpty(item.action);
      return action;
    },
  },
  apply_patch: {
    chatName: 'apply_patch',
    callType: 'apply_patch_call',
    description: () => 'Creates, changes or deletes one file of the app you work for. The diff is in the V4A format and names no file: '
      + 'for create_file every line of the new file starts with "+"; for update_file each changed place starts with a line "@@" '
      + '(or "@@ " and the function or class it is in), followed by about three unchanged lines before and after, each starting with a space, '
      + 'the removed lines starting with "-" and the added lines starting with "+". delete_file needs no diff.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['create_file', 'update_file', 'delete_file'] },
        path: { type: 'string', description: 'The file, relative to the project folder.' },
        diff: { type: 'string', description: 'The V4A diff. Leave it out for delete_file.' },
      },
      required: ['type', 'path'],
    },
    toCall: input => ({
      operation: {
        type: input.type ?? 'update_file',
        path: input.path ?? '',
        ...(input.type === 'delete_file' ? {} : { diff: input.diff ?? '' }),
      },
    }),
    toArguments: item => withoutEmpty(item.operation),
  },
  computer: {
    chatName: 'computer',
    callType: 'computer_call',
    description: () => COMPUTER_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: { actions: { type: 'array', items: COMPUTER_ACTION, description: 'What to do, in order.' } },
      required: ['actions'],
    },
    toCall: input => ({ actions: listOf(input.actions ?? (input.type ? input : undefined)).map(computerAction), pending_safety_checks: [] }),
    toArguments: item => ({ actions: listOf(item.actions) }),
  },
  computer_use_preview: {
    chatName: 'computer',
    callType: 'computer_call',
    description: tool => `${COMPUTER_DESCRIPTION} One action per call. Screen: ${[tool.environment, tool.display_width, tool.display_height].filter(Boolean).join(' x ')}`,
    parameters: COMPUTER_ACTION,
    toCall: input => ({ action: computerAction(input), pending_safety_checks: [] }),
    toArguments: item => withoutEmpty(item.action),
  },
};

/** The kind of a tool the calling app runs, or undefined when the tool is not one of these. A shell in a container runs at OpenAI. */
export function providerToolKind(tool: JsonObject): ProviderToolKind | undefined {
  const type = tool.type;
  if (type === 'shell' && isRecord(tool.environment) && tool.environment.type !== 'local') return undefined;
  return typeof type === 'string' && Object.hasOwn(PROVIDER_TOOLS, type) ? type as ProviderToolKind : undefined;
}

export function providerToolName(kind: ProviderToolKind): string {
  return PROVIDER_TOOLS[kind].chatName;
}

export function providerToolSchema(kind: ProviderToolKind, tool: JsonObject): { description: string; parameters: JsonObject } {
  return { description: PROVIDER_TOOLS[kind].description(tool), parameters: PROVIDER_TOOLS[kind].parameters };
}

/** The call item for a model's call. Its id is its call id: an app may answer a local_shell call with either. */
export function providerCallItem(kind: ProviderToolKind, callId: string, argumentsJson: string, status: ResponseItemStatus): ProviderToolCallOutputItem {
  const input = parsed(argumentsJson);
  const tool = PROVIDER_TOOLS[kind];
  return { type: tool.callType, id: callId, call_id: callId, status, ...tool.toCall(isRecord(input) ? input : {}) };
}

/** The tool kind and arguments of a call item in the history, or undefined when the item is no such call. */
export function providerCallOf(item: JsonObject): { kind: ProviderToolKind; argumentsJson: string } | undefined {
  const kind = item.type === 'computer_call' && !Array.isArray(item.actions) ? 'computer_use_preview'
    : (Object.keys(PROVIDER_TOOLS) as ProviderToolKind[]).find(candidate => PROVIDER_TOOLS[candidate].callType === item.type);
  return kind && { kind, argumentsJson: JSON.stringify(PROVIDER_TOOLS[kind].toArguments(item)) };
}

function shellOutputText(entry: unknown): string {
  if (!isRecord(entry)) return String(entry);
  const outcome = isRecord(entry.outcome) ? entry.outcome : {};
  const exitCode = numberOrNull(outcome.exit_code);
  return [
    entry.stdout,
    entry.stderr ? `stderr:\n${entry.stderr}` : '',
    outcome.type === 'timeout' ? 'The command ran out of time.' : '',
    exitCode === null ? '' : `Exit code: ${exitCode}`,
  ].filter(Boolean).join('\n');
}

const NO_SHELL_OUTPUT = 'The app returned no output for this call. A call whose "commands" list is empty runs nothing.';

/** What the app answered a call with, as the output of an ordinary tool, or undefined when the item is no such answer. */
export function providerCallOutput(item: JsonObject): { callId: unknown; output: unknown } | undefined {
  switch (item.type) {
    case 'shell_call_output':
      return { callId: item.call_id, output: listOf(item.output).map(shellOutputText).join('\n\n') || NO_SHELL_OUTPUT };
    case 'local_shell_call_output':
      return { callId: item.call_id ?? item.id, output: item.output };
    case 'apply_patch_call_output':
      return { callId: item.call_id, output: `${item.status === 'failed' ? TOOL_ERROR_MARK : ''}${item.output ?? item.status ?? ''}` };
    case 'computer_call_output':
      return {
        callId: item.call_id,
        output: isRecord(item.output) && (item.output.image_url || item.output.file_id) ? [{ ...item.output, type: 'input_image' }] : item.output,
      };
    default:
      return undefined;
  }
}
