import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { readAhead } from '@/utils/readAhead';
import { isNotThere } from '@/utils/transientFileRetry';
import { linesOfFile, lastLines, recordsIn, textIn, timeIn, type ChatLine, type Fields } from './lines';
import { startReading, UnknownFormatError, type ChatSource, type Reading, type TalkFile, type TalkPart } from './types';

export const claudeCodeChats = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

const HELPER = /^agent-(.+)\.jsonl$/;
export const isClaudeCodeChat = (name: string) => name.endsWith('.jsonl') && !HELPER.test(name);

const KNOWN = new Set(['user', 'assistant', 'system', 'summary', 'attachment', 'queue-operation', 'file-history-snapshot', 'progress', 'custom-title', 'ai-title', 'last-prompt', 'mode', 'cost-state', 'tools-used', 'atis-latch',
  'agent-name', 'agent-color', 'agent-setting', 'tag', 'pr-link', 'worktree-state', 'content-replacement', 'fork-context-ref',
  'api-request', 'api-request-blob', 'api-request-shape', 'permission-mode']);

/** What the program itself wrote into the words of a person. */
const OF_THE_PROGRAM = /<(system-reminder|local-command-caveat|command-message|ide_opened_file|ide_selection|ide_diagnostics)>[\s\S]*?<\/\1>/g;
const OUTPUT_OF_COMMAND = /^\s*<local-command-std(?:out|err)>/;
/** What the program puts around a message of another agent. Any other tag in it is a word of that agent, such as `Promise<string>`. */
const AROUND_WORDS_OF_AGENT = /<\/?(?:cross-session-message|agent-message|task-notification)(?: [^<>]*)?>/g;
const INTERRUPTED = /^\[Request interrupted by user/;
const between = (text: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1].trim();

function wordsOfPerson(text: string): string {
  const command = between(text, 'command-name');
  if (command) return [command, between(text, 'command-args')].filter(Boolean).join(' ');
  return text.replace(OF_THE_PROGRAM, '')
    .replace(/<bash-input>/g, '! ')
    .replace(/<\/?(?:bash-input|bash-stdout|bash-stderr|user-memory-input)>/g, '')
    .trim();
}

const summaryIn = (text: string): string => text.replace(OF_THE_PROGRAM, '')
  .replace(/^This session is being continued[^\n]*\n+(?:Summary:\n)?/, '')
  .replace(/\n\n(?:If you need specific details from before|Please continue the conversation|Continue the conversation from where)[\s\S]*$/, '')
  .trim();

type Content = string | Fields[];
const contentIn = (line: Fields): Content | undefined => {
  const { content } = line.message as Fields ?? {};
  return typeof content === 'string' ? content : Array.isArray(content) ? recordsIn(content) : undefined;
};

function fileIn({ type, source, title }: Fields): TalkFile[] {
  const { type: kind, media_type: mimeType, data } = source as Fields ?? {};
  if (typeof data !== 'string') return [];
  const bytes = Buffer.from(data, kind === 'text' ? 'utf8' : 'base64');
  return [{ name: textIn(title), mimeType: textIn(mimeType) ?? (type === 'image' ? 'image/png' : 'application/pdf'), data: bytes }];
}

const isFile = ({ type }: Fields) => type === 'image' || type === 'document';
const textOf = (content: unknown, change: (text: string) => string): string =>
  typeof content === 'string' ? change(content)
    : recordsIn(content).flatMap(({ type, text }) => type === 'text' && typeof text === 'string' ? change(text) || [] : []).join('\n\n');

/** A file the person named in a message: Claude Code read it for the AI then. */
function namedFile(attachment: Fields): TalkFile[] {
  const { type, file } = attachment.content as Fields ?? {};
  const { content, base64, type: mimeType } = file as Fields ?? {};
  const name = typeof attachment.filename === 'string' ? path.win32.basename(attachment.filename) : undefined;
  if (type === 'text' && typeof content === 'string') return [{ name, mimeType: 'text/plain', data: Buffer.from(content) }];
  return typeof base64 === 'string'
    ? [{ name, mimeType: textIn(mimeType) ?? (type === 'pdf' ? 'application/pdf' : 'image/png'), data: Buffer.from(base64, 'base64') }] : [];
}

/** Something the program wrote for the AI in the name of the person, such as the answer of a helper that worked beside. */
function wordOfHelper(line: Fields, text: string): Pick<TalkPart & { by: 'helper' }, 'helper' | 'name' | 'text'> | undefined {
  const { kind } = line.origin as Fields ?? {};
  const isFromProgram = typeof kind === 'string' && kind !== 'human';
  if (!isFromProgram && !/^\s*<task-notification>/.test(text)) return undefined;
  const notice = text.includes('<task-notification>') ? text : '';
  const summary = between(notice, 'summary');
  return {
    helper: between(notice, 'task-id') ?? '',
    name: /"(.+)"/.exec(summary ?? '')?.[1] ?? summary,
    text: between(notice, 'result') ?? summary ?? text.replace(AROUND_WORDS_OF_AGENT, '').trim(),
  };
}

type Open = { part: TalkPart; message?: unknown; isCommand?: boolean };

async function* partsOf(lines: AsyncIterable<ChatLine>, belongs: (line: ChatLine) => boolean, reading: Reading): AsyncGenerator<TalkPart> {
  let open: Open | undefined;
  const finished = (): TalkPart[] => {
    const part = open?.part;
    open = undefined;
    return part && (part.text || part.files?.length || (part.by === 'ai' && part.steps.length)) ? [part] : [];
  };
  for await (const line of lines) {
    const { value } = line;
    reading.bytes = line.end;
    if (!value) { reading.damaged += 1; continue; }
    if (!KNOWN.has(String(value.type))) reading.unknown += 1;
    if (!belongs(line)) continue;
    const id = textIn(value.uuid) ?? `line-${line.number}`;
    const at = timeIn(value.timestamp);

    if (value.type === 'assistant') {
      const { id: rawMessage, model, content } = value.message as Fields ?? {};
      const message = textIn(rawMessage);
      if (model === '<synthetic>') continue;
      if (!open || open.part.by !== 'ai' || !message || open.message !== message) {
        yield* finished();
        open = { message, part: { by: 'ai', id, at, ai: textIn(model), text: '', steps: [] } };
      }
      const { part } = open;
      if (part.by !== 'ai') continue;
      for (const block of typeof content === 'string' ? [{ type: 'text', text: content }] : recordsIn(content)) {
        if (block.type === 'text' && typeof block.text === 'string') part.text = [part.text, block.text.trim()].filter(Boolean).join('\n\n');
        else if (typeof block.name === 'string' && typeof block.id === 'string') {
          part.steps.push({ id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) });
        }
      }
      continue;
    }

    if (value.type === 'attachment') {
      const attachment = value.attachment as Fields ?? {};
      if (attachment.type === 'file' && open?.part.by === 'person') open.part.files = [...open.part.files ?? [], ...namedFile(attachment)];
      if (attachment.type === 'queued_command' && attachment.commandMode !== 'task-notification') {
        yield* finished();
        const files = recordsIn(attachment.prompt).filter(isFile).flatMap(fileIn);
        open = { part: { by: 'person', id, at, text: textOf(attachment.prompt, wordsOfPerson), files } };
      }
      continue;
    }

    const content = value.type === 'user' ? contentIn(value) : undefined;
    if (content === undefined || value.isMeta === true) continue;
    const blocks = typeof content === 'string' ? [] : content;
    for (const result of blocks.filter(({ type }) => type === 'tool_result')) {
      yield* finished();
      yield {
        by: 'step', id: `${id}-${result.tool_use_id}`, at, step: String(result.tool_use_id),
        text: textOf(result.content, text => text.replace(OF_THE_PROGRAM, '').trim()),
        files: recordsIn(result.content).filter(isFile).flatMap(fileIn),
        ...(result.is_error === true ? { failed: true } : {}),
      };
    }
    const whole = textOf(content, text => INTERRUPTED.test(text) ? '' : text);
    if (OUTPUT_OF_COMMAND.test(whole)) {
      if (open?.isCommand) open = undefined;
      continue;
    }
    const helper = wordOfHelper(value, whole);
    const files = blocks.filter(isFile).flatMap(fileIn);
    if (!whole && files.length === 0) continue;
    yield* finished();
    open = value.isCompactSummary === true ? { part: { by: 'summary', id, at, text: summaryIn(whole) } }
      : helper ? { part: { by: 'helper', id, at, ...helper } }
        : { part: { by: 'person', id, at, text: wordsOfPerson(whole), files }, isCommand: whole.includes('<command-name>') };
  }
  yield* finished();
}

interface Place {
  number: number;
  before?: string;
  /** The line before it in the file is the one before it in the talk. */
  follows: boolean;
  isSaid: boolean;
  message?: string;
  isResult: boolean;
  /** The first line of the helper it is from, for a Claude Code that kept helpers in the chat itself. */
  helper?: string;
}

/**
 * A chat in which the person went back holds all the ways it went. The last one is the talk. The lines of steps that ran
 * at the same time stand beside it.
 */
async function wayOfTalk(file: string, isHelperFile: boolean) {
  const at = new Map<string, number>();
  const places: Place[] = [];
  for await (const { number, value } of linesOfFile(file)) {
    if (typeof value?.uuid !== 'string') continue;
    const before = textIn(value.parentUuid) ?? textIn(value.logicalParentUuid);
    const content = contentIn(value);
    const above = before === undefined ? undefined : at.get(before);
    at.set(value.uuid, places.length);
    places.push({
      number, before,
      follows: value.subtype === 'compact_boundary' || value.isCompactSummary === true,
      isSaid: value.type === 'user' || value.type === 'assistant',
      message: value.type === 'assistant' ? textIn((value.message as Fields)?.id) : undefined,
      isResult: Array.isArray(content) && content.some(({ type }) => type === 'tool_result'),
      helper: value.isSidechain === true && !isHelperFile ? (above === undefined ? undefined : places[above].helper) ?? value.uuid : undefined,
    });
  }

  const linesOf = (helper: string | undefined): Set<number> => {
    const way = new Set<number>();
    const lastOfThis = (index: number) => { while (index >= 0 && places[index].helper !== helper) index -= 1; return index; };
    let index = places.findLastIndex(place => place.isSaid && place.helper === helper);
    while (index >= 0 && !way.has(index)) {
      way.add(index);
      const { before, follows } = places[index];
      index = before === undefined ? (follows ? lastOfThis(index - 1) : -1) : at.get(before) ?? lastOfThis(index - 1);
    }
    const messages = new Set([...way].flatMap(place => places[place].message ?? []));
    places.forEach(({ message }, place) => { if (message && messages.has(message)) way.add(place); });
    places.forEach(({ isResult, before }, place) => { if (isResult && before && way.has(at.get(before) ?? -1)) way.add(place); });
    return new Set([...way].map(place => places[place].number));
  };
  return { linesOf, helpers: [...new Set(places.flatMap(({ helper }) => helper ?? []))] };
}

type Known = Partial<Pick<ChatSource, 'title' | 'folder' | 'startedAt' | 'version'>> & { session?: string };

/** Reads until the first words of the person. Without any, the file is no chat for somebody. */
async function beginningOf(file: string, isHelperFile: boolean): Promise<Known | undefined> {
  const known: Known = {};
  let isKnown = false;
  let isStrange = false;
  async function* noted(): AsyncGenerator<ChatLine> {
    for await (const line of linesOfFile(file)) {
      const { value } = line;
      if (value) {
        known.folder ??= textIn(value.cwd);
        known.startedAt ??= timeIn(value.timestamp);
        known.version ??= textIn(value.version);
        known.session ??= textIn(value.sessionId);
        if (value.type === 'summary') known.title ??= textIn(value.summary);
        isKnown ||= KNOWN.has(String(value.type));
        isStrange ||= (value.type === 'user' || value.type === 'assistant') && contentIn(value) === undefined;
      }
      yield line;
    }
  }
  const isOfChat = ({ value }: ChatLine) => isHelperFile || value?.isSidechain !== true;
  for await (const part of partsOf(noted(), isOfChat, startReading())) {
    if (part.by === 'person') return { ...known, title: known.title ?? buildConversationTitle(part.text || (part.files?.[0]?.name ?? '')) };
  }
  if (isStrange || (!isKnown && (await fs.stat(file)).size > 0)) throw new UnknownFormatError('claude-code', known.version);
  return undefined;
}

export interface FileOfChat { file: string; bytes: number; changedAt: number }

function sourceOf(file: FileOfChat, session: string, known: Known, isHelperFile: boolean): ChatSource {
  let helpersInside: string[] | undefined;
  const talkOf = (helper?: string) => async function* (reading: Reading) {
    const way = await wayOfTalk(file.file, isHelperFile);
    helpersInside = way.helpers;
    const lines = way.linesOf(helper);
    yield* partsOf(linesOfFile(file.file), ({ number }) => lines.has(number), reading);
  };
  const source: ChatSource = {
    app: 'claude-code', session, title: known.title ?? '', folder: known.folder, startedAt: known.startedAt, at: file.changedAt,
    mark: String(file.bytes), bytes: file.bytes, version: known.version, talk: talkOf(),
  };
  if (isHelperFile) return source;
  return { ...source, helpers: async () => [
    ...await helperFilesOf(file.file, session),
    ...(helpersInside ??= (await wayOfTalk(file.file, isHelperFile)).helpers).map(helper => ({ ...source, session: helper, title: '', talk: talkOf(helper) })),
  ] };
}

async function filesIn(folder: string, isOne: (name: string) => boolean): Promise<FileOfChat[]> {
  const names = await fs.readdir(folder).catch(error => { if (isNotThere(error)) return []; throw error; });
  return Promise.all(names.filter(isOne).map(async name => {
    const { size, mtimeMs } = await fs.stat(path.join(folder, name));
    return { file: path.join(folder, name), bytes: size, changedAt: mtimeMs };
  }));
}

const isHelperFile = (name: string) => HELPER.test(name);

/** An older Claude Code put the helpers of all chats of a folder beside each other. The lines in them name the chat. */
async function helpersBesideChats(folder: string): Promise<Map<string, FileOfChat[]>> {
  const helpers = new Map<string, FileOfChat[]>();
  for await (const { helper, session } of readAhead(await filesIn(folder, isHelperFile), async file => {
    for await (const { value } of linesOfFile(file.file)) if (textIn(value?.sessionId)) return { helper: file, session: textIn(value?.sessionId) };
    return { helper: file, session: undefined };
  })) if (session) helpers.set(session, [...helpers.get(session) ?? [], helper]);
  return helpers;
}

const besideChats = new Map<string, { changedAt: number; helpers: ReturnType<typeof helpersBesideChats> }>();

async function helperFilesOf(file: string, session: string): Promise<ChatSource[]> {
  const folder = path.dirname(file);
  const { mtimeMs } = await fs.stat(folder);
  if (besideChats.get(folder)?.changedAt !== mtimeMs) {
    const helpers = helpersBesideChats(folder);
    besideChats.set(folder, { changedAt: mtimeMs, helpers });
    helpers.catch(() => besideChats.delete(folder));
  }
  const beside = (await besideChats.get(folder)!.helpers).get(session) ?? [];
  const own = await filesIn(path.join(folder, session, 'subagents'), isHelperFile);
  const sources = await Promise.all([...own, ...beside].map(async helper => {
    const known = await beginningOf(helper.file, true).catch(() => undefined);
    if (!known) return [];
    const { description } = await fs.readFile(helper.file.replace(/\.jsonl$/, '.meta.json'), 'utf8').then(JSON.parse).catch(() => ({}));
    return [sourceOf(helper, HELPER.exec(path.basename(helper.file))![1], { ...known, title: textIn(description) ?? known.title }, true)];
  }));
  return sources.flat();
}

/** `undefined` when it is no chat of a person. */
export async function readClaudeCodeChat(file: FileOfChat): Promise<ChatSource | undefined> {
  const known = await beginningOf(file.file, false);
  if (!known) return undefined;
  const last = await lastLines(file.file, file.bytes);
  const newest = (field: string) => last.findLast(line => textIn(line[field]))?.[field] as string | undefined;
  const title = newest('customTitle') ?? newest('aiTitle') ?? known.title;
  const at = timeIn(last.findLast(({ timestamp }) => timeIn(timestamp))?.timestamp) ?? file.changedAt;
  return { ...sourceOf(file, path.basename(file.file, '.jsonl'), { ...known, title }, false), at };
}
