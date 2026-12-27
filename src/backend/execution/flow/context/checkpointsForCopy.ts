import { createLogger } from '@/utils/logger';
import type { SharedState } from '../types';
import { copyArchive } from './archiveFiles';
import { validateContextCheckpoints, type ContextCheckpoint, type ContextCheckpoints } from './checkpoint';

const log = createLogger('backend/flow/context/checkpointsForCopy');

/** Without an archive of its own, the next summary of the copy writes one from the chat itself. */
async function withArchiveIn(conversationId: string, { archiveUri: _uri, archiveRanges, archivedThroughId, ...checkpoint }: ContextCheckpoint): Promise<ContextCheckpoint> {
  if (!archiveRanges) return checkpoint;
  try {
    const { ranges, root } = await copyArchive(archiveRanges, conversationId);
    return { ...checkpoint, archiveUri: root?.resourceUri, archiveRanges: ranges, archivedThroughId };
  } catch (error) {
    log.warn('A copied chat goes on without the archive of the chat it comes from', { conversationId, error });
    return checkpoint;
  }
}

/** The summaries of a chat that hold for its copy too: the copy begins with every message they cover. */
export async function checkpointsForCopy(source: Readonly<SharedState>, copy: SharedState): Promise<ContextCheckpoints | undefined> {
  const differs = source.messages.findIndex((message, index) => message.id !== copy.messages[index]?.id);
  const common = differs < 0 ? source.messages : source.messages.slice(0, differs);
  const checkpoints = Object.entries(validateContextCheckpoints(source.contextCheckpoints, common) ?? {});
  if (!checkpoints.length) return undefined;
  const copies: ContextCheckpoints = {};
  for (const [scope, checkpoint] of checkpoints) copies[scope] = await withArchiveIn(copy.conversationId!, checkpoint);
  return copies;
}
