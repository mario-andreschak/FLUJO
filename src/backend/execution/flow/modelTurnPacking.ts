import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import type { ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import { createLogger } from '@/utils/logger';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { inModelTurnQueue, modelTurnsDirectory } from './modelTurnArchive';
import { pieceNames, type FinalOutcome, type PieceTree, type SavedTurn } from './modelTurnFrames';
import { decoded, oldHead, oldOutcome, oldOutcomeFile, oldTurnIn, openOldTurn } from './modelTurnOldFiles';
import { mediaFile } from './modelTurnRequest';
import { forgetTurns, ModelTurnStore, TURN_FILES } from './modelTurnStore';
import { PieceWriter, readText } from './modelTurnText';

const log = createLogger('backend/execution/flow/modelTurnPacking');

const DAY_MS = 24 * 60 * 60_000;
const FIRST_SWEEP_MS = 10 * 60_000;
/** The log is packed again when it has grown to a part of the pack, so packing costs no more than what was added. */
const LOG_SHARE = 1 / 4;
const TURNS_TOGETHER = 1000;
/** The pack is built here with the same code that writes a chat, and takes its place when it is whole. */
const PACKING = 'packing';
/** Pages that version 2 wrote beside its requests; nothing ever reads them. */
const OLD_PAGES = 'canonical';

interface Found { files: Map<string, { size: number; changedAt: number }>; oldTurns: string[] }

async function lookInto(directory: string): Promise<Found> {
  const files: Found['files'] = new Map(), oldTurns: string[] = [];
  for (const file of await fs.readdir(directory, { withFileTypes: true })) {
    const old = oldTurnIn(file.name);
    if (!file.isFile()) continue;
    if (old) oldTurns.push(old);
    const { size, mtimeMs } = await fs.stat(path.join(directory, file.name));
    files.set(file.name, { size, changedAt: mtimeMs });
  }
  return { files, oldTurns };
}

const isSame = (left: Found, right: Found): boolean => left.files.size === right.files.size
  && [...left.files].every(([name, { size, changedAt }]) => {
    const now = right.files.get(name);
    return now?.size === size && now.changedAt === changedAt;
  });

function isDue({ files }: Found): boolean {
  if ([...files.values()].some(({ changedAt }) => changedAt > Date.now() - DAY_MS)) return false;
  const { size = 0, changedAt: packedAt = 0 } = files.get(TURN_FILES.packed) ?? {};
  return [...files].some(([name, file]) => name === TURN_FILES.log ? file.size >= size * LOG_SHARE
    : oldTurnIn(name) !== undefined && file.changedAt > packedAt);
}

/** Takes over what the request reaches. A name is made from its text, so a damaged piece is found here. */
async function copyPieces(from: ModelTurnStore, to: ModelTurnStore, { depth, pieces }: PieceTree, copied: Set<string>): Promise<void> {
  for (const name of pieceNames(pieces)) {
    if (copied.has(`${depth}${name}`)) continue;
    copied.add(`${depth}${name}`);
    const text = await from.piece(name);
    if (to.keep(text) !== name) throw new Error('A piece of the archived requests is damaged.');
    if (to.isFull) await to.save();
    if (depth) await copyPieces(from, to, { depth: depth - 1, pieces: text }, copied);
  }
}

const HASH_LENGTH = 64;
/** Every hash in the text counts, so no picture is ever taken for unused. */
async function hashesIn(text: AsyncIterable<string>, found: Set<string>): Promise<void> {
  let end = '';
  for await (const part of text) {
    const both = end + part;
    for (const [hash] of both.matchAll(/(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])/g)) found.add(hash);
    end = both.slice(-HASH_LENGTH - 1);
  }
}

/** An old request as pieces, once what they give back is byte for byte what the file holds. */
async function takeOver(directory: string, id: string, to: ModelTurnStore): Promise<SavedTurn> {
  const bytes = await openOldTurn(directory, id);
  if (!bytes) throw new Error('It is gone.');
  const original = createHash('sha256'), again = createHash('sha256');
  const writer = new PieceWriter(to);
  let start = '', entry: ModelTurnIndexEntry | undefined;
  const text = decoded((async function* () {
    for await (const part of bytes) {
      original.update(part);
      yield part;
    }
  })());
  for await (const part of text) {
    if (!entry) entry = oldHead(start += part)?.entry;
    writer.add(part);
    await writer.pause();
  }
  if (entry?.id !== id) throw new Error('It is not the request that its name says.');
  const turn: SavedTurn = { entry, text: writer.end() };
  for await (const part of readText(to, turn.text!)) again.update(part);
  if (original.digest('hex') !== again.digest('hex')) throw new Error('It is not plain text.');
  return turn;
}

/** Tells what the new pack holds: the old files that are no longer needed, and the pictures that still are. */
async function buildPack(directory: string, conversationId: string, found: Found): Promise<{ taken: string[]; media: Set<string> }> {
  const target = path.join(directory, PACKING);
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(target);
  const from = await ModelTurnStore.open(directory), to = await ModelTurnStore.open(target, 'write');
  const taken: string[] = [], media = new Set<string>(), copied = new Set<string>();
  const packed = new Set<string>();
  let turns: SavedTurn[] = [], outcomes: Array<[string, FinalOutcome]> = [];
  const save = async () => {
    await to.save({ turns, outcomes });
    turns = [];
    outcomes = [];
  };
  const add = async (turn: SavedTurn, outcome: FinalOutcome | undefined) => {
    packed.add(turn.entry.id);
    turns.push(turn);
    if (outcome) outcomes.push([turn.entry.id, outcome]);
    const named = turn.text ?? turn.fields?.media;
    if (named) await hashesIn(readText(to, named), media);
    if (turns.length === TURNS_TOGETHER) await save();
    await nextTurn();
  };
  try {
    for (const turn of [...from.turns.values()].sort((left, right) => left.entry.timestamp - right.entry.timestamp)) {
      for (const tree of turn.text ? [turn.text] : Object.values(turn.fields ?? {})) await copyPieces(from, to, tree, copied);
      await add(turn, from.outcomeOf(turn.entry.id));
    }
    for (const id of found.oldTurns) {
      try {
        if (!from.turns.has(id)) {
          const outcome = from.outcomeOf(id) ?? await oldOutcome(directory, conversationId, id);
          await add(await takeOver(directory, id, to), outcome);
        }
        taken.push(id);
      } catch (error) {
        if (['ENOSPC', 'EDQUOT'].includes(fileErrorCode(error) ?? '')) throw error;
        log.warn(`An old archived request of the chat ${conversationId} stays as it is.`, error);
      }
    }
    await save();
  } finally {
    await from.close();
    await to.close();
    forgetTurns(target);
  }
  const written = await ModelTurnStore.open(target);
  await written.close();
  forgetTurns(target);
  if (written.turns.size !== packed.size) throw new Error('The packed requests cannot be read back.');
  return { taken, media };
}

async function removeUnusedMedia(directory: string, used: ReadonlySet<string>): Promise<void> {
  const files = await fs.readdir(path.join(directory, 'media')).catch(() => []);
  for (const file of files) {
    const { mtimeMs } = await fs.stat(mediaFile(directory, file));
    if (!used.has(file) && mtimeMs < Date.now() - DAY_MS) await fs.rm(mediaFile(directory, file), { force: true });
  }
}

/** Until the new pack has its place, nothing of the chat has changed; after that, all else is only cleaned up. */
async function packChat(directory: string, conversationId: string): Promise<void> {
  const found = await lookInto(directory);
  if (!isDue(found)) return;
  const target = path.join(directory, PACKING);
  try {
    const { taken, media } = await buildPack(directory, conversationId, found);
    await inModelTurnQueue(conversationId, async () => {
      if (!isSame(found, await lookInto(directory))) return;
      await retryTransientFileOperation(() => fs.rename(path.join(target, TURN_FILES.log), path.join(directory, TURN_FILES.packed)),
        { label: 'model-turns-pack' });
      forgetTurns(directory);
      const over = taken.flatMap(id => [`${id}.v2.json.gz`, `${id}.json.gz`, oldOutcomeFile(id)]);
      for (const file of [TURN_FILES.log, OLD_PAGES, ...over]) await fs.rm(path.join(directory, file), { recursive: true, force: true });
      if (taken.length === found.oldTurns.length) await removeUnusedMedia(directory, media);
    });
  } finally {
    await fs.rm(target, { recursive: true, force: true });
  }
}

/** Packs the requests of the chats that nobody wrote to for a day, one chat after the other. */
export async function packModelTurns(): Promise<void> {
  const root = modelTurnsDirectory();
  for (const chat of await fs.readdir(root).catch(() => [])) {
    try {
      await withWorkspaceMutation(() => packChat(path.join(root, chat), chat));
    } catch (error) {
      if (fileErrorCode(error) !== 'ENOENT') log.warn(`The archived requests of the chat ${chat} are packed another day.`, error);
    }
  }
}

const host = globalThis as typeof globalThis & { __flujoModelTurnPacking?: Set<string> };
const started = host.__flujoModelTurnPacking ??= new Set();

export function startModelTurnPacking(): void {
  const workspace = workspaceCacheKey('model-turn-packing');
  if (started.has(workspace)) return;
  started.add(workspace);
  const sweepIn = (wait: number) => setTimeout(bindToCurrentWorkspace(() => {
    void packModelTurns().finally(() => sweepIn(DAY_MS));
  }), wait).unref();
  sweepIn(FIRST_SWEEP_MS);
}
