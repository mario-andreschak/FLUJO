import { createReadStream, promises as fs } from 'node:fs';
import { BACKUP_INFO, CHATS } from '@/backend/services/backups/layout';
import { openZipInput } from '@/backend/utils/zip/zipFile';
import { readZipMembers, ZipFormatError, zipMemberChunks, type StoredZipMember, type ZipInput } from '@/backend/utils/zip/zipReader';
import { chatGptChat, fileIdIn } from './chatGpt';
import { claudeChat } from './claudeWeb';
import type { Fields } from './lines';
import type { ChatSource, TalkFile } from './types';

const OPEN = new Set([...'{['].map(sign => sign.charCodeAt(0)));
const CLOSE = new Set([...'}]'].map(sign => sign.charCodeAt(0)));
const [QUOTE, BACKSLASH] = [...'"\\'].map(sign => sign.charCodeAt(0));

/** The objects of a list in JSON, one at a time: the whole list can be larger than the memory. */
export async function* objectsIn(chunks: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let depth = 0;
  let isInWords = false;
  let isEscaped = false;
  let begun: Buffer[] = [];
  for await (const chunk of chunks) {
    let from = depth > 1 ? 0 : -1;
    for (let at = 0; at < chunk.length; at += 1) {
      const sign = chunk[at];
      if (isInWords) {
        if (isEscaped) isEscaped = false;
        else if (sign === BACKSLASH) isEscaped = true;
        else if (sign === QUOTE) isInWords = false;
      } else if (sign === QUOTE) isInWords = true;
      else if (OPEN.has(sign)) {
        depth += 1;
        if (depth === 2) from = at;
      } else if (CLOSE.has(sign)) {
        depth -= 1;
        if (depth !== 1) continue;
        yield Buffer.concat([...begun, chunk.subarray(from, at + 1)]);
        begun = [];
        from = -1;
      }
    }
    if (from >= 0) begun.push(chunk.subarray(from));
  }
}

/** A file of an export by the id it has in the chats, as far as the export holds it. */
export type FileOfExport = (id: string) => (Pick<TalkFile, 'data'> & { name: string }) | undefined;


export interface ChatOfExport {
  /** Missing when it is written in a way FLUJO does not know. */
  source?: ChatSource;
  /** How much of the file is read once it is here, from 0 to 1. */
  progress: number;
}

export type ExportFile = { close(): Promise<void> } & (
  | { chats(): AsyncGenerator<ChatOfExport> }
  /** A backup of FLUJO, and the ids of the chats in it. */
  | { backup: ZipInput; ids: string[] }
);

/** The file holds no chats that FLUJO knows. */
export class NoExportError extends Error {
  constructor() {
    super('There are no chats in this file that FLUJO can read.');
    this.name = 'NoExportError';
  }
}

function sourceIn(object: Buffer, files: FileOfExport): ChatSource | undefined {
  let chat: Fields;
  try { chat = JSON.parse(object.toString('utf8')) as Fields; } catch { return undefined; }
  return chatGptChat(chat, files) ?? claudeChat(chat);
}

async function* chatsIn(lists: ReadonlyArray<{ size: number; chunks: AsyncIterable<Buffer> }>, files: FileOfExport): AsyncGenerator<ChatOfExport> {
  const total = lists.reduce((sum, { size }) => sum + size, 0);
  let read = 0;
  async function* counted(chunks: AsyncIterable<Buffer>) {
    for await (const chunk of chunks) {
      yield chunk;
      read += chunk.length;
    }
  }
  for (const { chunks } of lists) {
    for await (const object of objectsIn(counted(chunks))) yield { source: sourceIn(object, files), progress: read / total };
  }
}

async function isZip(file: string): Promise<boolean> {
  const opened = await fs.open(file);
  try {
    const { buffer } = await opened.read(Buffer.alloc(2), 0, 2, 0);
    return buffer.toString('latin1') === 'PK';
  } finally {
    await opened.close();
  }
}

const LISTS = /(?:^|\/)conversations(?:-\d+)?\.json$/;

/** Opens the export of ChatGPT, of Claude or of FLUJO, as a zip file or as the list of chats in it. */
export async function openExport(file: string): Promise<ExportFile> {
  if (!await isZip(file)) {
    const { size } = await fs.stat(file);
    return {
      chats: () => chatsIn([{ size, chunks: createReadStream(file, { highWaterMark: 256 * 1024 }) }], () => undefined),
      close: async () => undefined,
    };
  }
  const input = await openZipInput(file);
  let members: StoredZipMember[];
  try {
    members = await readZipMembers(input);
  } catch (error) {
    await input.close();
    if (error instanceof ZipFormatError) throw new NoExportError();
    throw error;
  }
  const lists = members.filter(({ name }) => LISTS.test(name)).sort((left, right) => left.name.localeCompare(right.name));
  const close = () => input.close();
  if (members.some(({ name }) => name === BACKUP_INFO)) {
    return { backup: input, close, ids: members.flatMap(({ name }) => name.startsWith(CHATS) ? name.slice(CHATS.length).replace(/\.json$/, '') || [] : []) };
  }
  if (lists.length === 0) {
    await input.close();
    throw new NoExportError();
  }
  const byId = new Map(members.flatMap(member => {
    const id = member.directory ? undefined : fileIdIn(member.name.split('/').at(-1)!);
    return id ? [[id, member] as const] : [];
  }));
  const files: FileOfExport = id => {
    const member = byId.get(id);
    return member && { name: member.name.split('/').at(-1)!, data: zipMemberChunks(input, member) };
  };
  return {
    chats: () => chatsIn(lists.map(member => ({ size: member.size, chunks: zipMemberChunks(input, member) })), files),
    close,
  };
}
