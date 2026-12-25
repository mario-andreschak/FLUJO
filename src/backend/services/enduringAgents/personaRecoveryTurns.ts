import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { nameOfPiece, pieceNames, type PieceTree, type SavedTurn } from '@/backend/execution/flow/modelTurnFrames';
import { forgetTurns, ModelTurnStore } from '@/backend/execution/flow/modelTurnStore';
import { readText, Turns } from '@/backend/execution/flow/modelTurnText';
import { createSnapshotFolder } from '@/backend/services/workspace/snapshotInput';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { PersonaRecoveryError } from './personaRecoveryError';
import type { PersonaRecoveryFile } from './personaRecoveryZip';

const CountSchema = z.number().int().nonnegative();
export const ModelTurnEntrySchema = z.object({
  archiveVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]), id: EnduringAgentIdSchema, conversationId: EnduringAgentIdSchema,
  runId: z.string().optional(), node: z.object({ nodeId: z.string().min(1), nodeName: z.string().optional() }).strict(),
  modelId: z.string().min(1).max(256), modelName: z.string(), adapter: z.string().min(1), operation: z.string().min(1),
  timestamp: CountSchema, outcome: z.enum(['running', 'completed', 'error', 'cancelled']), attempt: z.number().int().positive(),
  inputMode: z.enum(['full-history', 'latest-message', 'isolated']).optional(),
  canonicalMessageCount: CountSchema, wireMessageCount: CountSchema, mediaCount: CountSchema,
}).strict();
export const ModelTurnMediaSchema = z.array(z.object({
  id: z.string().min(1), parameterPath: z.string().min(1), kind: z.enum(['image', 'audio', 'video', 'file']),
  mimeType: z.string().min(1), byteLength: CountSchema, sha256: z.string().regex(/^[a-f0-9]{64}$/),
  encoding: z.enum(['data-url', 'base64', 'file']), filename: z.string().optional(),
}).strict());

async function checkPieces(store: ModelTurnStore): Promise<void> {
  const turns = new Turns();
  for (const name of store.savedPieces) {
    const text = await store.piece(name);
    if (text === undefined || nameOfPiece(text) !== name) throw new Error('A piece of the archived requests is damaged.');
    if (turns.isOver) await turns.next();
  }
  const checked = new Set<string>();
  const check = async ({ depth, pieces }: PieceTree): Promise<void> => {
    for (const name of pieceNames(pieces)) {
      if (checked.has(`${depth}${name}`)) continue;
      checked.add(`${depth}${name}`);
      if (!store.has(name)) throw new Error('A piece of the archived requests is missing.');
      if (depth) await check({ depth: depth - 1, pieces: (await store.piece(name))! });
    }
  };
  for (const { text, fields } of store.turns.values()) for (const tree of text ? [text] : Object.values(fields ?? {})) await check(tree);
}

async function jsonOf(store: ModelTurnStore, tree: PieceTree | undefined): Promise<unknown> {
  if (!tree) return undefined;
  const parts: string[] = [];
  for await (const part of readText(store, tree)) parts.push(part);
  return JSON.parse(parts.join(''));
}

const mediaOf = async (store: ModelTurnStore, { text, fields }: SavedTurn) =>
  ModelTurnMediaSchema.parse(text ? (await jsonOf(store, text) as { media: unknown }).media : await jsonOf(store, fields?.media));

/** The requests of one chat, once all that belongs to them is there. They are unpacked on the disk, where their size does not matter. */
export async function* savedTurnsIn(conversationId: string, files: readonly PersonaRecoveryFile[]) {
  const folder = await createSnapshotFolder('recovery-turns');
  try {
    for (const file of files) await fs.writeFile(path.join(folder, path.posix.basename(file.path)), file.chunks(), { mode: 0o600 });
    const store = await ModelTurnStore.open(folder);
    try {
      await checkPieces(store);
      for (const [dispatchId, turn] of store.turns) {
        const entry = ModelTurnEntrySchema.parse({ ...turn.entry, outcome: store.outcomes.get(dispatchId) ?? turn.entry.outcome });
        const media = await mediaOf(store, turn);
        if (entry.id !== dispatchId || entry.conversationId !== conversationId || entry.mediaCount !== media.length) throw new Error('It belongs to another request.');
        yield { entry, media };
      }
    } catch (error) {
      if (fileErrorCode(error)) throw error;
      throw new PersonaRecoveryError(`Invalid recovery model-turn archive: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await store.close();
      forgetTurns(folder);
    }
  } finally { await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
