import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ModelTurnMediaDescriptor } from '@/shared/types/modelTurn';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import type { PieceTree } from './modelTurnFrames';
import { RequestJson, type KeptMedia, type RequestMedia, type RequestPart } from './modelTurnJson';
import { openArchiveFile, type ModelTurnStore } from './modelTurnStore';
import { endsGroup, keepText, PieceWriter, treeOf } from './modelTurnText';
import type { ModelInputSnapshot } from './types';

export interface ArchivedRequest {
  canonicalMessages: readonly FlujoChatMessage[];
  genericWire: OpenAI.ChatCompletionMessageParam[];
  sdkRequest: unknown;
  modelInput?: ModelInputSnapshot;
}

/** Some messages in a row, whose pieces have a name together. */
interface MessageGroup {
  messages: readonly FlujoChatMessage[];
  startsList: boolean;
  name: string;
  /** The media in it, with their place in the group. */
  media: Array<{ at: number; medium: ModelTurnMediaDescriptor }>;
}

/** Finished messages never change. For as long as they are in memory, a long chat is recognised by them without writing it out again. */
const groupsOfFinishedMessages = new WeakMap<FlujoChatMessage, MessageGroup>();

export const mediaFile = (directory: string, sha256: string): string => path.join(directory, 'media', sha256);

async function hashFile(source: FileHandle, copy?: FileHandle): Promise<{ sha256: string; byteLength: number }> {
  const sum = createHash('sha256');
  let byteLength = 0;
  for await (const bytes of source.createReadStream({ start: 0, autoClose: false })) {
    sum.update(bytes);
    byteLength += bytes.length;
    await copy?.appendFile(bytes);
  }
  return { sha256: sum.digest('hex'), byteLength };
}

async function isKept(directory: string, sha256: string): Promise<boolean> {
  return fs.access(mediaFile(directory, sha256)).then(() => true, () => false);
}

/** The file gets its name, which is its hash, when all of it is on the disk. */
async function writeMedia(directory: string, write: (file: FileHandle) => Promise<string>): Promise<void> {
  const unfinished = path.join(directory, 'media', `${randomUUID()}.tmp`);
  await fs.mkdir(path.dirname(unfinished), { recursive: true });
  try {
    const file = await fs.open(unfinished, 'wx', 0o600);
    let sha256: string;
    try {
      sha256 = await write(file);
      await file.datasync();
    } finally {
      await file.close();
    }
    await retryTransientFileOperation(() => fs.rename(unfinished, mediaFile(directory, sha256)), { label: 'model-turns-media' });
  } catch (error) {
    await fs.rm(unfinished, { force: true });
    throw error;
  }
}

async function keepMedia(directory: string, media: RequestMedia): Promise<KeptMedia> {
  if ('data' in media) {
    const { data } = media;
    const sha256 = createHash('sha256').update(data).digest('hex');
    if (!await isKept(directory, sha256)) {
      await writeMedia(directory, async file => { await file.writeFile(data); return sha256; });
    }
    return { sha256, byteLength: data.length };
  }
  const source = await openArchiveFile(media.file).catch(() => undefined);
  if (!source) return undefined;
  try {
    let kept = await hashFile(source);
    if (!await isKept(directory, kept.sha256)) {
      await writeMedia(directory, async file => { kept = await hashFile(source, file); return kept.sha256; });
    }
    return kept;
  } finally {
    await source.close();
  }
}

const pathOf = (index: number): string => `canonicalMessages[${index}]`;

function* asItIs(value: unknown): Generator<RequestPart, void, KeptMedia> {
  if (!Array.isArray(value)) {
    yield { text: JSON.stringify(value) };
    return;
  }
  yield { text: '[' };
  for (const [index, item] of value.entries()) yield { text: (index ? ',' : '') + JSON.stringify(item) };
  yield { text: ']' };
}

/** Puts a request into the store of its chat and tells where its parts are. Only what the chat did not hold yet is new. */
export async function writeRequest(store: ModelTurnStore, directory: string, request: ArchivedRequest): Promise<{
  fields: Record<string, PieceTree>;
  media: number;
}> {
  const writer = new PieceWriter(store), json = new RequestJson();
  const fields: Record<string, PieceTree> = {};
  const run = async <T>(parts: Generator<RequestPart, T, KeptMedia>): Promise<T> => {
    let next = parts.next();
    while (!next.done) {
      const part = next.value;
      let kept: KeptMedia;
      if ('media' in part) kept = await keepMedia(directory, part.media);
      else if ('element' in part) writer.addElement(part.element);
      else writer.add(part.text);
      if (writer.needsPause) await writer.pause();
      next = parts.next(kept);
    }
    return next.value;
  };

  const messages = request.canonicalMessages;
  const groupFrom = async (start: number): Promise<MessageGroup> => {
    const names: string[] = [], media: MessageGroup['media'] = [];
    let end = start;
    do {
      const before = json.media.length, at = pathOf(end);
      names.push(...keepText(store, (end ? ',' : '[') + await run(json.json(messages[end], at))));
      for (const medium of json.media.splice(before)) media.push({ at: end - start, medium: { ...medium, parameterPath: medium.parameterPath.slice(at.length) } });
      end++;
      if (writer.needsPause) await writer.pause();
    } while (end < messages.length && !endsGroup(names));
    const group = { messages: messages.slice(start, end), startsList: !start, name: store.keep(names.join('')), media };
    if (endsGroup(names) && group.messages.every(Object.isFrozen)) groupsOfFinishedMessages.set(messages[start], group);
    return group;
  };
  const groups: string[] = [];
  for (let start = 0; start < messages.length;) {
    const known = groupsOfFinishedMessages.get(messages[start]);
    const isHere = known && store.has(known.name) && known.startsList === !start
      && known.messages.every((message, index) => message === messages[start + index]);
    const group = isHere ? known : await groupFrom(start);
    for (const { at, medium } of group.media) json.media.push({ ...medium, parameterPath: pathOf(start + at) + medium.parameterPath });
    groups.push(group.name);
    start += group.messages.length;
  }
  groups.push(store.keep(store.keep(messages.length ? ']' : '[]')));
  fields.canonicalMessages = treeOf(store, groups, 1);

  for (const name of ['genericWire', 'sdkRequest'] as const) {
    if (request[name] === undefined) continue;
    await run(json.parts(request[name], name));
    fields[name] = writer.end();
  }
  const { provenance, counts, contextCompaction } = request.modelInput ?? {};
  for (const [name, value] of Object.entries({ media: json.media, provenance, counts, contextCompaction })) {
    if (value === undefined) continue;
    await run(asItIs(value));
    fields[name] = writer.end();
  }
  return { fields, media: json.media.length };
}
