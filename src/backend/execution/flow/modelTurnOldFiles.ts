import path from 'node:path';
import { pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { parseModelTurnOutcomeRecord, type ModelDispatchOutcome, type ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import type { FinalOutcome } from './modelTurnFrames';
import { openArchiveFile } from './modelTurnStore';

/** Before a chat stored everything once, each request was a file of its own: version 1 and 2, the latter with its outcome beside it. */
const OLD_FILE = /^([A-Za-z0-9_-]+)(?:\.v2)?\.json\.gz$/;
const HEAD = /^(\{"version":[12],"entry":)(\{[^]*?\})(?=,"(?:canonicalMessages|genericWire)":)/;

const ARCHIVED = /^(?:turns\.(?:pack|log)|[A-Za-z0-9_-]+(?:\.json\.gz|\.v2\.json\.gz|\.outcome\.json)|media\/[a-f0-9]{64})$/;

/** Whether a file in the folder of a chat holds something of its requests. All else is unfinished or was never read. */
export const isArchived = (file: string): boolean => ARCHIVED.test(file);

export const oldTurnIn = (file: string): string | undefined => OLD_FILE.exec(file)?.[1];
export const oldOutcomeFile = (id: string): string => `${id}.outcome.json`;

export async function openOldTurn(directory: string, id: string): Promise<AsyncIterable<Buffer> | undefined> {
  const file = await openArchiveFile(path.join(directory, `${id}.v2.json.gz`)) ?? await openArchiveFile(path.join(directory, `${id}.json.gz`));
  return file && pipeline(file.createReadStream(), createGunzip(), () => undefined);
}

export async function* decoded(bytes: AsyncIterable<Buffer>): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  for await (const part of bytes) yield decoder.decode(part, { stream: true });
  yield decoder.decode();
}

export async function oldOutcome(directory: string, conversationId: string, id: string): Promise<FinalOutcome | undefined> {
  const file = await openArchiveFile(path.join(directory, oldOutcomeFile(id)));
  if (!file) return undefined;
  try {
    return parseModelTurnOutcomeRecord(JSON.parse(await file.readFile('utf8')), conversationId, id).outcome;
  } finally {
    await file.close();
  }
}

/** The entry of an old request, with the text before and after it. */
export function oldHead(text: string): { before: string; entry: ModelTurnIndexEntry; after: string } | undefined {
  const [head, before, entry] = HEAD.exec(text) ?? [];
  return head === undefined ? undefined : { before, entry: JSON.parse(entry), after: text.slice(head.length) };
}

/** The whole text of an old request, with the outcome it has now. */
export async function* oldTurnText(
  text: AsyncIterable<string>, conversationId: string, id: string, outcome: ModelDispatchOutcome | undefined,
): AsyncGenerator<string> {
  let start: string | undefined = '';
  for await (const part of text) {
    if (start === undefined) {
      yield part;
      continue;
    }
    start += part;
    const head = oldHead(start);
    if (!head) continue;
    const { before, entry, after } = head;
    if (entry.id !== id || entry.conversationId !== conversationId) throw new Error('The archived request belongs to another chat.');
    yield before + JSON.stringify({ ...entry, outcome: outcome ?? entry.outcome }) + after;
    start = undefined;
  }
  if (start !== undefined) throw new Error('The archived request is damaged.');
}
