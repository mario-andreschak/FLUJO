import { createLogger } from '@/utils/logger';
import type { SharedState } from '../types';
import { copyArchive } from './archiveFiles';
import { validateContextCheckpoints, type ContextCheckpoint, type ContextCheckpoints } from './checkpoint';

const log = createLogger('backend/flow/context/checkpointsForCopy');

/** Without an archive of its own, the next summary of the copy writes one from the chat itself. */
async function withArchiveOf(from: string, to: string, { archiveUri: _uri, archiveRanges, archivedThroughId, ...checkpoint }: ContextCheckpoint): Promise<ContextCheckpoint> {
  if (!archiveRanges) return checkpoint;
  try {
    const { ranges, root } = await copyArchive(archiveRanges, from, to);
    return { ...checkpoint, archiveUri: root?.resourceUri, archiveRanges: ranges, archivedThroughId };
  } catch (error) {
    log.warn('A copied chat goes on without the archive of the chat it comes from', { conversationId: to, from, error });
    return checkpoint;
  }
}

/** The summaries of a chat that hold for its copy too: the copy begins with every message they cover. */
export async function checkpointsForCopy(source: Readonly<SharedState>, copy: SharedState): Promise<ContextCheckpoints | undefined> {
  const sourceTurns = source.messages.filter(message => message.role !== 'system');
  const copyTurns = copy.messages.filter(message => message.role !== 'system');
  const differs = sourceTurns.findIndex((message, index) => message.id !== copyTurns[index]?.id);
  const common = differs < 0 ? sourceTurns : sourceTurns.slice(0, differs);
  const checkpoints = Object.entries(validateContextCheckpoints(source.contextCheckpoints, common) ?? {});
  if (!checkpoints.length) return undefined;
  const copies: ContextCheckpoints = {};
  for (const [scope, checkpoint] of checkpoints) copies[scope] = await withArchiveOf(source.conversationId!, copy.conversationId!, checkpoint);
  return copies;
}
