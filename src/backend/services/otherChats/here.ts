import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { OtherApp, OtherChat, OtherChats, UnreadableChats } from '@/shared/types/broughtChats';
import { createLogger } from '@/utils/logger';
import { readAhead } from '@/utils/readAhead';
import { isNotThere } from '@/utils/transientFileRetry';
import { getWorkspacesDir } from '@/utils/workspace';
import { copiesLookup } from './bringIn';
import { claudeCodeChats, isClaudeCodeChat, readClaudeCodeChat, type FileOfChat } from './claudeCode';
import { codexHome, isCodexChat, readCodexChat, titlesOfCodex, type CodexChat } from './codex';
import { UnknownFormatError, type ChatSource } from './types';

/** The chats of Claude Code and Codex on the computer FLUJO runs on. Their files are only ever read. */
const log = createLogger('backend/services/otherChats/here');

const ANSWER_WITHIN_MS = 700;

type Source = ChatSource & Partial<Pick<CodexChat, 'isHelper' | 'parent' | 'originator'>>;
interface Known { looks: Map<string, Look>; reading?: Promise<void> }
interface Look { changedAt: number; bytes: number; source?: Source; unreadable?: UnknownFormatError }

interface Place {
  app: OtherApp;
  folders(): string[];
  isChat(name: string): boolean;
  /** How deep under the folders the chats are. */
  depth: number;
  read(file: FileOfChat): Promise<Source | undefined>;
}

const PLACES: readonly Place[] = [
  { app: 'claude-code', folders: () => [claudeCodeChats()], isChat: isClaudeCodeChat, depth: 1, read: readClaudeCodeChat },
  {
    app: 'codex', folders: () => [path.join(codexHome(), 'sessions'), path.join(codexHome(), 'archived_sessions')],
    isChat: isCodexChat, depth: 3, read: readCodexChat,
  },
];

const host = globalThis as typeof globalThis & { __flujoChatsOfOtherApps?: Known };
const known: Known = host.__flujoChatsOfOtherApps ??= { looks: new Map() };

/** Names only: nothing is opened. */
async function* filesIn(folder: string, { isChat, depth }: Place): AsyncGenerator<string> {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(error => {
    if (!isNotThere(error)) log.warn('A folder of another app could not be read', { error });
    return [];
  });
  for (const entry of entries) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory() && depth > 0) yield* filesIn(file, { isChat, depth: depth - 1 } as Place);
    else if (entry.isFile() && isChat(entry.name)) yield file;
  }
}

/** Which of the apps have chats here. */
export async function appsWithChats(): Promise<OtherApp[]> {
  const found = await Promise.all(PLACES.map(async place => {
    for (const folder of place.folders()) for await (const _file of filesIn(folder, place)) return [place.app];
    return [];
  }));
  return found.flat();
}

async function lookAt(place: Place, file: FileOfChat): Promise<void> {
  const { changedAt, bytes } = file;
  const before = known.looks.get(file.file);
  if (before?.changedAt === changedAt && before.bytes === bytes) return;
  const look: Look = { changedAt, bytes };
  try {
    look.source = await place.read(file);
  } catch (error) {
    if (error instanceof UnknownFormatError) look.unreadable = error;
    else log.warn('A chat of another app could not be read', { app: place.app, error });
  }
  known.looks.set(file.file, look);
}

async function readAll(): Promise<void> {
  const files: Array<{ place: Place; file: FileOfChat }> = [];
  for (const place of PLACES) {
    const names: string[] = [];
    for (const folder of place.folders()) for await (const name of filesIn(folder, place)) names.push(name);
    const stats = readAhead(names, async name => fs.stat(name).then(({ size, mtimeMs }) => ({ file: name, bytes: size, changedAt: mtimeMs }), () => undefined));
    for await (const file of stats) if (file) files.push({ place, file });
  }
  const there = new Set(files.map(({ file }) => file.file));
  for (const name of known.looks.keys()) if (!there.has(name)) known.looks.delete(name);
  files.sort((left, right) => right.file.changedAt - left.file.changedAt);
  for await (const _look of readAhead(files, ({ place, file }) => lookAt(place, file)));
}

/** Resolves with whether everything was looked at within that time. */
async function lookAround(withinMs?: number): Promise<boolean> {
  const reading = known.reading ??= readAll().finally(() => { known.reading = undefined; });
  if (withinMs === undefined) return reading.then(() => true);
  return Promise.race([reading.then(() => true), pause(withinMs, false)]);
}

/** The folders in which FLUJO itself starts Claude Code and Codex. */
const RUNTIMES = /^[^\\/]+[\\/]db[\\/](?:claude|codex)-runtime(?:[\\/]|$)/;

const isOfFlujo = ({ originator, folder }: Source): boolean =>
  originator?.toLowerCase().startsWith('flujo') === true || (folder !== undefined && RUNTIMES.test(path.relative(getWorkspacesDir(), folder)));

const idOf = ({ app, session }: ChatSource) => `${app}:${session}`;

function chatsKnown(): Source[] {
  const sources = [...known.looks.values()].flatMap(({ source }) => source ?? []);
  return sources.filter(source => !source.isHelper && !isOfFlujo(source));
}

function unreadableChats(): UnreadableChats[] {
  const counts = new Map<string, UnreadableChats>();
  for (const { unreadable } of known.looks.values()) {
    if (!unreadable) continue;
    const { app, version } = unreadable;
    const key = `${app} ${version}`;
    counts.set(key, { app, version, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return [...counts.values()];
}

/** What there is, the newest first. It answers quickly with what is known, while the rest is still being read. */
export async function otherChatsHere(): Promise<OtherChats> {
  const isDone = await lookAround(ANSWER_WITHIN_MS);
  const [titles, copies] = await Promise.all([titlesOfCodex(), copiesLookup()]);
  const chats = chatsKnown().map((source): OtherChat => {
    const { app, folder, at, bytes, mark, session } = source;
    const { last } = copies(source);
    return {
      id: idOf(source), app, folder, at, bytes, title: (app === 'codex' && titles.get(session)) || source.title,
      ...(last ? { here: { chat: last.id, ...(last.broughtIn?.mark === mark ? {} : { grown: true as const }) } } : {}),
    };
  });
  return { chats: chats.sort((left, right) => right.at - left.at), unreadable: unreadableChats(), isReading: !isDone };
}

function withHelpersOfCodex(source: Source, all: readonly Source[]): ChatSource {
  if (source.app !== 'codex') return source;
  return { ...source, helpers: async () => all.filter(({ app, parent }) => app === 'codex' && parent === source.session).map(helper => withHelpersOfCodex(helper, all)) };
}

/** The chats with these ids as they are now. Only what FLUJO found by itself has one. */
export async function sourcesOf(ids: readonly string[]): Promise<Map<string, ChatSource>> {
  await lookAround();
  const titles = await titlesOfCodex();
  const all = [...known.looks.values()].flatMap(({ source }) => source ?? []);
  const wanted = new Set(ids);
  return new Map(chatsKnown().filter(source => wanted.has(idOf(source))).map(source => [
    idOf(source), withHelpersOfCodex({ ...source, title: (source.app === 'codex' && titles.get(source.session)) || source.title }, all),
  ]));
}
