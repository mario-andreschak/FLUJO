import { promises as fs } from 'node:fs';
import path from 'node:path';
import { TurnFiles } from '@/backend/execution/flow/modelTurnFrames';

/** What the files of a chat hold, read from the disk without the archive. */
export async function archivedTurns(directory: string): Promise<TurnFiles> {
  const files = await Promise.all(['turns.pack', 'turns.log'].map(file => fs.readFile(path.join(directory, file)).catch(() => undefined)));
  return new TurnFiles(files.filter(file => file !== undefined));
}

export const archivedIds = async (directory: string): Promise<string[]> => [...(await archivedTurns(directory)).turns.keys()];
