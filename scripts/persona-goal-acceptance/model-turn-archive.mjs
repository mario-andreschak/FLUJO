import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { TurnFiles } from '../../src/backend/execution/flow/modelTurnFrames.ts';

const TURN_FILES = ['turns.pack', 'turns.log'];

/** The requests to an AI that a chat of this run archived, oldest first, from its folder in db/model-turns (docs/performance/model-turn-archive.md). */
export async function readRuntimeModelTurns(directory) {
  const files = await Promise.all(TURN_FILES.map(name => fs.readFile(path.join(directory, name)).catch(error => {
    if (error?.code === 'ENOENT') return Buffer.alloc(0);
    throw error;
  })));
  const archive = new TurnFiles(files);
  archive.check();
  const sourceFileSha256 = createHash('sha256').update(Buffer.concat(files)).digest('hex');
  return [...archive.turns.values()].map(saved => {
    const { entry } = saved;
    if (entry.archiveVersion !== 3 || entry.outcome !== 'running' || entry.conversationId !== path.basename(directory)) {
      throw new Error('Invalid runtime model-turn archive identity');
    }
    return {
      turn: { ...entry, outcome: archive.outcomes.get(entry.id) ?? entry.outcome, sourceFileSha256 },
      request: archive.part(saved, 'sdkRequest'),
    };
  }).toSorted((left, right) => left.turn.timestamp - right.turn.timestamp || left.turn.id.localeCompare(right.turn.id));
}
