import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import type { ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import { createLogger } from '@/utils/logger';
import { fileErrorCode, isNotThere, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { inModelTurnQueue, modelTurnsDirectory, untilChatChanges } from './modelTurnArchive';
import { pieceNames, TURN_FILES, type PieceTree, type SavedTurn } from './modelTurnFrames';
import { decoded, oldHead, oldOutcome, oldOutcomeFile, oldTurnIn, openOldTurn } from './modelTurnOldFiles';
import { mediaFile } from './modelTurnRequest';
import { forgetTurns, ModelTurnStore, packingLooks } from './modelTurnStore';
import { PieceWriter, readText, Turns } from './modelTurnText';

const log = createLogger('backend/execution/flow/modelTurnPacking');

const DAY_MS = 24 * 60 * 60_000;
/** A chat that was written to within this time is at work: packing it now would be for nothing. */
const AT_WORK_MS = 60_000;
/** The log is packed again when it has grown to a part of the pack, so packing costs no more than what was added. */
const LOG_SHARE = 1 / 4;
const TURNS_TOGETHER = 1000;
/** Each packing builds its pack in a folder of its own, with the same code that writes a chat. */
const PACKING = 'packing-';
/** Pages that version 2 wrote beside its requests; nothing ever reads them. */
const OLD_PAGES = 'canonical';
/** Every hash in a text counts, so no picture is ever taken for unused. */
const HASH = /(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])/g;

/** Old requests that are damaged stay as they are. They are looked at once more after the next start. */
const damaged = new Set<string>();

const remove = (file: string): Promise<void> =>
  retryTransientFileOperation(() => fs.rm(file, { recursive: true, force: true }), { label: 'model-turns-remove' });

/** Puts an old request into the log like a new one. Its files go once what the chat holds is byte for byte the same. */
async function takeOver(directory: string, conversationId: string, id: string): Promise<void> {
  const store = await ModelTurnStore.open(directory, 'write');
  try {
    if (!store.turns.has(id)) {
      const outcome = store.outcomes.get(id) ?? await oldOutcome(directory, conversationId, id);
      const turn = await copyOf(directory, id, store);
      if (!turn) return;
      await store.save({ turns: [turn], ...(outcome && { outcomes: [[id, outcome]] }) });
    }
  } finally {
    await store.close();
  }
  for (const file of [oldOutcomeFile(id), `${id}.v2.json.gz`, `${id}.json.gz`]) await remove(path.join(directory, file));
}

async function copyOf(directory: string, id: string, store: ModelTurnStore): Promise<SavedTurn | undefined> {
  const bytes = await openOldTurn(directory, id);
  if (!bytes) return undefined;
  const original = createHash('sha256'), again = createHash('sha256');
  const writer = new PieceWriter(store);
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
    if (writer.needsPause) await writer.pause();
  }
  if (entry?.id !== id) throw new Error('It is not the request that its name says.');
  const turn = { entry, text: writer.end() };
  for await (const part of readText(store, turn.text)) again.update(part);
  if (original.digest('hex') !== again.digest('hex')) throw new Error('It is not plain text.');
  return turn;
}

/** One request at a time, so whatever else is to be saved, or a backup, comes in between. */
async function takeOverOldTurns(directory: string, conversationId: string, ids: readonly string[]): Promise<void> {
  const turns = new Turns();
  for (const id of ids) {
    const file = path.join(directory, id);
    if (damaged.has(file)) continue;
    try {
      await inModelTurnQueue(conversationId, () => takeOver(directory, conversationId, id));
    } catch (error) {
      if (['ENOSPC', 'EDQUOT'].includes(fileErrorCode(error) ?? '')) throw error;
      const isInUse = /^E[A-Z]+$/.test(fileErrorCode(error) ?? '');
      if (!isInUse) damaged.add(file);
      log.warn(`An old archived request of the chat ${conversationId} stays as it is${isInUse ? ' for now' : ''}.`, error);
    }
    await turns.rest();
  }
}

/** Copies all that the requests reach, and tells the hashes in it. What is damaged is missing in the copy too. */
async function copyTurns(from: ModelTurnStore, to: ModelTurnStore, signal: AbortSignal): Promise<{ hashes: Set<string>; isWhole: boolean }> {
  const copied = new Set<string>(), hashes = new Set<string>(), others = new Turns();
  let isWhole = true;
  const copy = async ({ depth, pieces }: PieceTree): Promise<void> => {
    for (const name of pieceNames(pieces)) {
      if (copied.has(`${depth}${name}`)) continue;
      copied.add(`${depth}${name}`);
      const text = await from.piece(name);
      if (text === undefined || to.keep(text) !== name) {
        isWhole = false;
        continue;
      }
      if (to.isFull) await to.save();
      if (others.isOver) await others.rest();
      signal.throwIfAborted();
      if (depth) await copy({ depth: depth - 1, pieces: text });
      else for (const [hash] of text.matchAll(HASH)) hashes.add(hash);
    }
  };
  let turns: SavedTurn[] = [];
  for (const turn of [...from.turns.values()].sort((left, right) => left.entry.timestamp - right.entry.timestamp)) {
    for (const tree of turn.text ? [turn.text] : Object.values(turn.fields ?? {})) await copy(tree);
    if (turns.push(turn) < TURNS_TOGETHER) continue;
    await to.save({ turns });
    turns = [];
  }
  await to.save({ turns, outcomes: [...from.outcomes] });
  return { hashes, isWhole };
}

async function buildPack(directory: string, target: string, signal: AbortSignal): Promise<{ hashes: Set<string>; isWhole: boolean }> {
  const stores = [await ModelTurnStore.open(directory)];
  try {
    const to = await withWorkspaceMutation(async () => {
      await fs.mkdir(target);
      return ModelTurnStore.open(target, 'write');
    });
    stores.push(to);
    const copied = await copyTurns(stores[0], to, signal);
    forgetTurns(target);
    const written = await ModelTurnStore.open(target);
    stores.push(written);
    if (!await written.holdsAllOf(to, signal)) throw new Error('The packed requests cannot be read back.');
    return copied;
  } finally {
    await Promise.all(stores.map(store => store.close()));
    forgetTurns(target);
  }
}

async function removeUnusedMedia(directory: string, used: ReadonlySet<string>): Promise<void> {
  const files = await fs.readdir(path.join(directory, 'media')).catch(() => []);
  for (const file of files) {
    const { mtimeMs } = await fs.stat(mediaFile(directory, file));
    if (!used.has(file) && mtimeMs < Date.now() - DAY_MS) await remove(mediaFile(directory, file));
  }
}

async function stateOf(file: string): Promise<{ size: number; changedAt: number }> {
  try {
    const { size, mtimeMs } = await fs.stat(file);
    return { size, changedAt: mtimeMs };
  } catch (error) {
    if (isNotThere(error)) return { size: 0, changedAt: 0 };
    throw error;
  }
}

const oldTurnsIn = async (directory: string): Promise<string[]> => (await fs.readdir(directory)).flatMap(file => oldTurnIn(file) ?? []);

/**
 * Until the new pack has its place, nothing of the chat has changed; after that, all else is only cleaned up. Tells
 * whether there is nothing to pack until something is added.
 */
async function packChat(directory: string, conversationId: string): Promise<boolean> {
  const packed = path.join(directory, TURN_FILES.packed), added = path.join(directory, TURN_FILES.log);
  const lookAt = () => Promise.all([stateOf(packed), stateOf(added)]);
  const before = await lookAt(), [pack, latest] = before;
  if (!latest.size || latest.size < pack.size * LOG_SHARE) return true;
  if (latest.changedAt > Date.now() - AT_WORK_MS) return false;
  const target = path.join(directory, `${PACKING}${randomUUID()}`);
  try {
    const copied = await untilChatChanges(conversationId, signal => buildPack(directory, target, signal));
    if (!copied) return false;
    const { hashes, isWhole } = copied;
    if (!isWhole) log.warn(`Some archived requests of the chat ${conversationId} were damaged. All others are packed.`);
    return await inModelTurnQueue(conversationId, async () => {
      if (JSON.stringify(await lookAt()) !== JSON.stringify(before)) return false;
      await replaceFileWithRetry(path.join(target, TURN_FILES.log), packed, { label: 'model-turns-pack' });
      forgetTurns(directory);
      await remove(added);
      if (isWhole && !(await oldTurnsIn(directory)).length) await removeUnusedMedia(directory, hashes);
      return true;
    });
  } finally {
    await withWorkspaceMutation(() => remove(target));
  }
}

/** Tells whether there is nothing to do for this chat until something is added. */
async function tidyChat(directory: string, conversationId: string): Promise<boolean> {
  let isTidy = true;
  for (const folder of await fs.readdir(directory)) {
    const file = path.join(directory, folder), isPacking = folder.startsWith(PACKING);
    if (folder === OLD_PAGES || (isPacking && (await stateOf(file)).changedAt < Date.now() - DAY_MS)) await withWorkspaceMutation(() => remove(file));
    else if (isPacking) isTidy = false;
  }
  await takeOverOldTurns(directory, conversationId, await oldTurnsIn(directory));
  if (!await packChat(directory, conversationId)) return false;
  return isTidy && (await oldTurnsIn(directory)).every(id => damaged.has(path.join(directory, id)));
}

/** Puts the requests of each chat into one small file, one chat after the other. */
export async function packModelTurns(): Promise<void> {
  const root = modelTurnsDirectory();
  for (const chat of await fs.readdir(root).catch(() => [])) {
    const directory = path.join(root, chat);
    if (packingLooks.get(directory)?.isTidy) continue;
    const look = { isTidy: false };
    packingLooks.set(directory, look);
    try {
      look.isTidy = await tidyChat(directory, chat);
    } catch (error) {
      if (!isNotThere(error)) log.warn(`The archived requests of the chat ${chat} are packed another time.`, error);
    }
  }
}
