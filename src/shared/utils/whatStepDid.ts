import type { ChangedLine } from '@/shared/types/earlierFiles';
import { changedLines } from './changedLines';
import { argumentsOf, fieldsOf, first, innerCall, plain, stepLineOf, type StepFacts, type StepSentence } from './stepLineOf';

/** One thing to read of a step. `name`: the file or the field it belongs to. `code`: the number a command failed with. */
export type StepPart =
  | { kind: 'asked' | 'text'; text: string; name?: string; code?: number }
  | { kind: 'lines'; lines: ChangedLine[]; name?: string }
  | { kind: 'fields'; of: 'sent' | 'answer'; fields: Array<{ name: string; text: string }> };

type Fields = Record<string, unknown>;
type Word = StepSentence['key'] extends `chat.step.${infer Name}` ? Name : never;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

function parsed(text: string): unknown {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** What apps wrap around what they say: `[{"type":"text","text":"…"}]`. */
function wordsInBlocks(value: unknown): string | undefined {
  const blocks = isObject(value) ? value.content : value;
  if (!Array.isArray(blocks) || !blocks.length || !blocks.every(block => isObject(block) && typeof block.type === 'string')) return undefined;
  const texts = blocks.flatMap(({ text }: Fields) => typeof text === 'string' ? [text] : []);
  return texts.length ? texts.join('\n') : undefined;
}

/** The answer without its wrapping: the text, and what is in it when it is data. */
function answerIn(result: string): { text: string; data?: unknown } {
  const data = parsed(result);
  const words = wordsInBlocks(data);
  return words === undefined ? { text: result, data } : { text: words, data: parsed(words) };
}

const isEmpty = (value: unknown) => value === null || value === undefined || value === ''
  || (typeof value === 'object' && Object.keys(value).length === 0);

/** Data the way a person reads it: a line for each value, with its name in front of it. */
function readable(value: unknown): string {
  if (Array.isArray(value)) {
    return value.filter(item => !isEmpty(item)).map(readable).join(value.some(item => typeof item === 'object') ? '\n\n' : '\n');
  }
  if (!isObject(value)) return String(value);
  return shownFields(value).map(({ name, text }) => `${name}:${text.includes('\n') ? `\n${text.replace(/^(?=.)/gm, '  ')}` : ` ${text}`}`).join('\n');
}

/** Names that begin with `_` are for programs. */
function shownFields(value: Fields): Array<{ name: string; text: string }> {
  return Object.entries(value)
    .filter(([name, field]) => !name.startsWith('_') && !isEmpty(field))
    .map(([name, field]) => ({ name: plain(name), text: readable(field) }));
}

function pathLine({ path, file, line, text }: Fields): string {
  return [path ?? file, line, text].filter(part => !isEmpty(part)).join(': ');
}

function treeLines(entries: unknown[], indent = ''): string[] {
  return entries.flatMap(entry => {
    if (!isObject(entry)) return [`${indent}${String(entry)}`];
    const { name, type, children } = entry;
    return [`${indent}${String(name)}${type === 'directory' ? '/' : ''}`, ...(Array.isArray(children) ? treeLines(children, `${indent}  `) : [])];
  });
}

/** What a tool found, or a folder it looked into, one in a line. */
function found({ matches, files, entries, tree }: Fields): string | undefined {
  const places = matches ?? files;
  if (Array.isArray(places)) return places.map(match => isObject(match) ? pathLine(match) : readable(match)).join('\n');
  const listed = entries ?? tree;
  return Array.isArray(listed) ? treeLines(listed).join('\n') : undefined;
}

/** What a command wrote. It may be data itself: then it stays as it is. */
function writtenBy(result: string): StepPart {
  const { text, data } = answerIn(result);
  const fields = fieldsOf(data);
  const { exit_code: code, cwd, stdout, stderr, output, error } = { ...fieldsOf(fields.metadata), ...fields };
  const isOfApp = [code, cwd, stdout].some(field => field !== undefined);
  const written = isOfApp ? [stdout, stderr, output, error].filter(part => typeof part === 'string') : [];
  return {
    kind: 'text',
    text: written.length ? written.filter(Boolean).join('\n') : text,
    ...(typeof code === 'number' && code !== 0 ? { code } : {}),
  };
}

/** What a tool found, without what only programs need. */
function foundIn(result: string): string {
  const { text, data } = answerIn(result);
  if (!isObject(data)) return data === undefined ? text : readable(data);
  const said = found(data) ?? data.content ?? data.text ?? data.error;
  return said === undefined ? readable(data) : wordsInBlocks(said) ?? readable(said);
}

const textsBefore = ['old_text', 'old_string', 'old_str', 'target_content', 'old_source'];
const textsAfter = ['new_text', 'new_string', 'new_str', 'replacement_content', 'new_source'];

function textAt(fields: Fields, names: string[]): string | undefined {
  return names.map(name => fields[name]).find((value): value is string => typeof value === 'string');
}

function linesOfEdit(edit: Fields): ChangedLine[] | undefined {
  const [before, after] = [textAt(edit, textsBefore), textAt(edit, textsAfter)];
  if (before === undefined && after === undefined) return undefined;
  /** Where the text stands in the file is not known. */
  return changedLines(before ?? '', after ?? '').lines.map(({ kind, text }) => ({ kind, text }));
}

const gap: ChangedLine = { kind: 'gap', text: '' };

const joined = (blocks: ChangedLine[][]) => blocks.flatMap((lines, at) => at ? [gap, ...lines] : lines);

const signs: Record<string, ChangedLine['kind'] | undefined> = { '+': 'added', '-': 'removed', ' ': 'same', '': 'same' };

/** A patch as Codex writes it (`*** Update File: …`), or as git does (`--- a/…`, `+++ b/…`). */
function partsOfPatch(patch: string): StepPart[] {
  const files: Array<{ name?: string; blocks: ChangedLine[][] }> = [];
  const rows = patch.replace(/\n$/, '').split('\n');
  rows.forEach((row, at) => {
    const name = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/.exec(row)?.[1]
      ?? (rows[at - 1]?.startsWith('--- ') ? /^\+\+\+ (?:b\/)?([^\t]+)/.exec(row)?.[1] : undefined);
    if (name) files.push({ name, blocks: [] });
    else if (row.startsWith('@@')) (files.at(-1) ?? files[files.push({ blocks: [] }) - 1]).blocks.push([]);
    else if (!/^(\*\*\* |diff --git |index |\\ No newline)/.test(row) && !(row.startsWith('--- ') && rows[at + 1]?.startsWith('+++ '))) {
      const kind = signs[row.slice(0, 1)];
      const file = files.at(-1);
      if (!kind || !file) return;
      if (!file.blocks.length) file.blocks.push([]);
      file.blocks.at(-1)!.push({ kind, text: row.slice(1) });
    }
  });
  return files.map(({ name, blocks }) => ({ kind: 'lines', name, lines: joined(blocks.filter(({ length }) => length)) }));
}

function changesIn(given: Fields): StepPart[] {
  const several = [given.edits, given.replacement_chunks].find(Array.isArray) ?? [given];
  const edits = several.flatMap(edit => {
    const lines = linesOfEdit(fieldsOf(edit));
    return lines?.length ? [lines] : [];
  });
  if (edits.length) return [{ kind: 'lines', lines: joined(edits) }];
  const patch = textAt(given, ['patch', 'diff', 'input']);
  const parts = patch ? partsOfPatch(patch) : [];
  if (parts.length) return parts;
  const text = textAt(given, ['content', 'file_text', 'code_content', 'contents']);
  return text === undefined ? [] : [{ kind: 'text', text }];
}

/** A file the way apps answer with it: its path, and its text or why there is none. A picture has only facts. */
function fileIn(value: unknown): { name: string; text: string; isText: boolean } | undefined {
  const { path, requested_path: asked, content, error, ...facts } = fieldsOf(value);
  const [name, text] = [path ?? asked, content ?? error];
  if (typeof name !== 'string') return undefined;
  return typeof text === 'string' ? { name, text, isText: true } : { name, text: readable(facts), isText: false };
}

/** What a tool read. A file may look like the answer of an app itself: what is not surely one stays as it came. */
function filesRead(result: string): StepPart[] {
  const { text, data } = answerIn(result);
  const one = fileIn(data);
  if (one?.isText) return [{ kind: 'text', text: one.text }];
  const several = isObject(data) && Array.isArray(data.files) ? data.files.map(fileIn) : [];
  return several.length && several.every(file => file !== undefined)
    ? several.map(({ name, text: said }) => ({ kind: 'text', name, text: said }))
    : [{ kind: 'text', text }];
}

const runs = new Set<Word>(['ran', 'ranCommand', 'ranScript', 'waited', 'stopped']);
const changes = new Set<Word>(['wrote', 'changed', 'changedFiles']);
const reads = new Set<Word>(['read', 'readFiles']);
const finds = new Set<Word>(['searched', 'searchedFiles', 'searchedWeb', 'searchedWebFor', 'looked', 'lookedAround']);

function everythingIn(value: unknown, of: 'sent' | 'answer'): StepPart[] {
  if (isEmpty(value)) return [];
  return isObject(value) ? [{ kind: 'fields', of, fields: shownFields(value) }] : [{ kind: 'text', text: readable(value) }];
}

/**
 * What a step did, as a person reads it: a command with its output, a change with its lines, a file with its text.
 * Claude, Codex, Antigravity, FLUJO's own apps and chats that were brought in all write it in their own way. Of an app
 * nobody knows it is everything, each with its name.
 */
export function whatStepDid(step: StepFacts & { result?: string; failed?: boolean }): StepPart[] {
  const facts = innerCall(step);
  const word = stepLineOf(facts).key.slice('chat.step.'.length) as Word;
  const { result } = step;
  const found: StepPart[] = result === undefined ? [] : [{ kind: 'text', text: foundIn(result) }];

  if (runs.has(word)) {
    const command = first(argumentsOf(facts.arguments), 'command', 'cmd', 'command_line', 'script', 'code', 'input');
    return [...(command ? [{ kind: 'asked' as const, text: command }] : []), ...(result === undefined ? [] : [writtenBy(result)])];
  }
  if (reads.has(word) && result !== undefined && !step.failed) return filesRead(result);
  if (reads.has(word) || finds.has(word)) return found;
  const given = parsed(facts.arguments ?? '') ?? facts.arguments;
  if (changes.has(word)) {
    const parts = changesIn(isObject(given) ? fieldsOf(given) : { input: given });
    if (parts.length) return step.failed ? [...parts, ...found] : parts;
  }
  const answer = result === undefined ? undefined : answerIn(result);
  return [...everythingIn(given, 'sent'), ...everythingIn(answer && (typeof answer.data === 'object' ? answer.data : answer.text), 'answer')];
}
