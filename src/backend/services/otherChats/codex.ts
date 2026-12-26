import os from 'node:os';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { isNotThere } from '@/utils/transientFileRetry';
import { fileOfDataUrl, linesOfFile, lastLines, recordsIn, textIn, timeIn, type ChatLine, type Fields } from './lines';
import type { FileOfChat } from './claudeCode';
import { startReading, UnknownFormatError, type ChatSource, type Reading, type TalkFile, type TalkPart } from './types';

const log = createLogger('backend/services/otherChats/codex');

export const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const SESSION = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/;
export const isCodexChat = (name: string) => name.startsWith('rollout-') && SESSION.test(name);

const LINES = new Set(['session_meta', 'response_item', 'event_msg', 'compacted', 'turn_context', 'world_state', 'token_usage_record']);
const ITEMS = new Set(['message', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'local_shell_call',
  'web_search_call', 'image_generation_call', 'tool_search_call', 'tool_search_output', 'reasoning', 'agent_message', 'compaction',
  'compaction_trigger', 'context_compaction', 'configuration_update', 'ghost_snapshot', 'other']);

/** What Codex tells its AI in the name of the person. */
const OF_THE_PROGRAM = new RegExp(`^\\s*(?:# AGENTS\\.md instructions|<(?:${[
  'environment_context', 'user_instructions', 'INSTRUCTIONS', 'turn_aborted', 'subagent_notification', 'agent_message_board_notification',
  'skill', 'hook_prompt', 'startup_context', 'permissions instructions', 'image name', '/image',
].join('|')})\\b|image content omitted because)`);

/** An editor puts what is open in it before the words of the person. */
const WORDS_IN_EDITOR = /^[\s\S]*## My request for Codex:/;

const SUMMARY_BEFORE = /^Another language model started[\s\S]*?assist with your own analysis:\s*/;

/** The item of a line. An older Codex wrote the item itself as the line. */
const itemIn = (value: Fields): Fields | undefined =>
  value.type === 'response_item' ? value.payload as Fields : ITEMS.has(String(value.type)) ? value : undefined;

const wordsOfPerson = (item: Fields): string => recordsIn(item.content)
  .flatMap(({ text }) => typeof text === 'string' && !OF_THE_PROGRAM.test(text) ? text.replace(WORDS_IN_EDITOR, '').trim() || [] : [])
  .join('\n\n').replace(/<\/?user_shell_command>|<\/?command>|<\/?result>/g, '').trim();

function picturesOf(content: unknown): TalkFile[] {
  const parts = recordsIn(content);
  return parts.flatMap((part, index) => {
    const name = /<image name=.* path="(.+)">/.exec(textIn(parts[index - 1]?.text) ?? '')?.[1];
    return fileOfDataUrl(part.image_url, name && path.win32.basename(name)) ?? [];
  });
}

const isOfPerson = (item: Fields): boolean =>
  item.type === 'message' && item.role === 'user' && (wordsOfPerson(item) !== '' || picturesOf(item.content).length > 0);

const textOf = (content: unknown): string => typeof content === 'string' ? content
  : recordsIn(content).flatMap(({ text }) => textIn(text) ?? []).join('\n\n');

function stepIn(item: Fields, id: string) {
  const step = { id: textIn(item.call_id) ?? id };
  switch (item.type) {
    case 'function_call': return {
      ...step, name: [item.namespace, item.name].filter(Boolean).join('__'), arguments: textIn(item.arguments) ?? '{}',
    };
    case 'custom_tool_call': return { ...step, name: String(item.name), arguments: JSON.stringify({ input: item.input }) };
    case 'local_shell_call': return { ...step, name: 'local_shell', arguments: JSON.stringify({ command: (item.action as Fields)?.command }) };
    case 'web_search_call': return { ...step, name: 'web_search', arguments: JSON.stringify(item.action ?? {}) };
    case 'tool_search_call': return { ...step, name: 'tool_search', arguments: JSON.stringify(item.arguments ?? {}) };
    default: return undefined;
  }
}

/** The turns the person took back later, by the numbers of their first and last line. */
async function takenBack(file: string): Promise<Array<[number, number]>> {
  const turns: number[] = [];
  const ranges: Array<[number, number]> = [];
  for await (const { number, value } of linesOfFile(file)) {
    if (!value) continue;
    const item = itemIn(value);
    if (item && isOfPerson(item)) turns.push(number);
    const event = value.type === 'event_msg' ? value.payload as Fields : undefined;
    if (event?.type !== 'thread_rolled_back') continue;
    const [first] = turns.splice(Math.max(0, turns.length - (Number(event.num_turns) || 0)));
    if (first !== undefined) ranges.push([first, number]);
  }
  return ranges;
}

async function* partsOf(lines: AsyncIterable<ChatLine>, without: Array<[number, number]>, reading: Reading): AsyncGenerator<TalkPart> {
  let ai: string | undefined;
  /** What the AI said last. The steps it begins right after belong to it. */
  let open: TalkPart & { by: 'ai' } | undefined;
  const finished = () => {
    const part = open;
    open = undefined;
    return part ? [part] : [];
  };
  let isFirst = true;
  for await (const { number, end, value } of lines) {
    reading.bytes = end;
    if (!value) { reading.damaged += 1; continue; }
    const isHead = isFirst;
    isFirst = false;
    if (without.some(([from, to]) => number >= from && number <= to)) continue;
    const id = `line-${number}`;
    const at = timeIn(value.timestamp);
    const payload = value.payload as Fields | undefined;
    if (value.type === 'turn_context') ai = textIn(payload?.model) ?? ai;
    if (value.type === 'compacted') {
      const text = (textIn(payload?.message) ?? '').replace(SUMMARY_BEFORE, '');
      if (open?.text && text.includes(open.text) && open.steps.length === 0) open = undefined;
      yield* finished();
      if (text) yield { by: 'summary', id, at, text };
      continue;
    }
    const item = itemIn(value);
    if (!item) {
      if (!isHead && !LINES.has(String(value.type)) && value.record_type === undefined) reading.unknown += 1;
      continue;
    }
    if (!ITEMS.has(String(item.type))) { reading.unknown += 1; continue; }

    const step = stepIn(item, id);
    if (step) {
      open ??= { by: 'ai', id, at, ai, text: '', steps: [] };
      open.steps.push(step);
      if (item.type !== 'web_search_call') continue;
      yield* finished();
      yield { by: 'step', id: `${id}-result`, at, step: step.id, text: '' };
    } else if (item.type === 'message' && item.role === 'assistant') {
      yield* finished();
      const text = textOf(item.content);
      if (text) open = { by: 'ai', id, at, ai, text, steps: [] };
    } else if (item.type === 'image_generation_call' && textIn(item.result)) {
      yield* finished();
      yield { by: 'ai', id, at, ai, text: '', steps: [], files: [{ mimeType: 'image/png', data: Buffer.from(String(item.result), 'base64') }] };
    } else if (isOfPerson(item)) {
      yield* finished();
      yield { by: 'person', id, at, text: wordsOfPerson(item), files: picturesOf(item.content) };
    } else if (item.type === 'agent_message' && textOf(item.content)) {
      yield* finished();
      yield { by: 'helper', id, at, helper: String(item.author), name: textIn(item.author), text: textOf(item.content) };
    } else if (typeof item.call_id === 'string') {
      const output = item.output ?? item.tools;
      const { content, success } = (typeof output === 'object' && !Array.isArray(output) ? output : {}) as Fields;
      yield* finished();
      yield {
        by: 'step', id, at, step: item.call_id, text: textOf(content ?? output), files: picturesOf(content ?? output),
        ...(success === false ? { failed: true } : {}),
      };
    }
  }
  yield* finished();
}

/** What the first line says about the chat. */
function headOf(value: Fields | undefined) {
  const meta = (value?.type === 'session_meta' ? value.payload : value) as Fields | undefined;
  if (typeof meta?.id !== 'string' || meta.role !== undefined) return undefined;
  const { subagent } = (typeof meta.source === 'object' ? meta.source ?? {} : {}) as Fields;
  const { thread_spawn: spawn } = (typeof subagent === 'object' ? subagent ?? {} : {}) as Fields;
  const { parent_thread_id: parent, agent_nickname: name } = spawn as Fields ?? {};
  return {
    folder: textIn(meta.cwd), startedAt: timeIn(meta.timestamp), version: textIn(meta.cli_version), originator: textIn(meta.originator),
    isHelper: subagent !== undefined, parent: textIn(parent), name: textIn(name),
  };
}

export type CodexChat = ChatSource & Pick<NonNullable<ReturnType<typeof headOf>>, 'isHelper' | 'parent' | 'originator'>;

/** `undefined` when it is no chat of a person. */
export async function readCodexChat(file: FileOfChat): Promise<CodexChat | undefined> {
  let head: ReturnType<typeof headOf>;
  let isEmpty = true;
  async function* noted(): AsyncGenerator<ChatLine> {
    for await (const line of linesOfFile(file.file)) {
      if (isEmpty) head = headOf(line.value);
      isEmpty = false;
      if (!head) return;
      yield line;
    }
  }
  let words: string | undefined;
  for await (const part of partsOf(noted(), [], startReading())) {
    if (part.by !== 'person') continue;
    words = part.text || (part.files?.[0]?.name ?? '');
    break;
  }
  if (isEmpty) return undefined;
  if (!head) throw new UnknownFormatError('codex');
  if (words === undefined) return undefined;
  const { name, ...known } = head;
  const session = SESSION.exec(file.file)![1];
  const at = timeIn((await lastLines(file.file, file.bytes)).findLast(({ timestamp }) => timeIn(timestamp))?.timestamp) ?? file.changedAt;
  return {
    app: 'codex', session, ...known, title: name ?? buildConversationTitle(words), at,
    mark: String(file.bytes), bytes: file.bytes,
    talk: async function* (reading) { yield* partsOf(linesOfFile(file.file), await takenBack(file.file), reading); },
  };
}

/** The names Codex or the person gave to chats. */
export async function titlesOfCodex(): Promise<Map<string, string>> {
  const file = path.join(codexHome(), 'session_index.jsonl');
  const titles = new Map<string, string>();
  try {
    for await (const { value } of linesOfFile(file)) {
      const [id, title] = [textIn(value?.id), textIn(value?.thread_name)];
      if (id && title) titles.set(id, title);
    }
  } catch (error) {
    if (!isNotThere(error)) log.warn('The names of the chats of Codex could not be read', { error });
  }
  return titles;
}
