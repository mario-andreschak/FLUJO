import { createHash } from 'node:crypto';
import { copyRunResourceToConversation, parseRunResourceUri, readRunResourceRange, writeRunResource } from '@/backend/services/runResources';
import { commitFlowDurableMutation, type FlowDurableMutationContext } from '../executionAuthority';
import { appendToArchive, type ArchiveNode, type ArchiveRange, type PersistArchiveNode } from './archive';

/** Writes the archive of a chat into the files of that chat. The same node is one file, however often it is written. */
export function archiveWriter(conversationId: string, nodeId?: string, durableContext: FlowDurableMutationContext = {}): PersistArchiveNode {
  return async (payload, sourceMessageCount) => {
    const text = JSON.stringify(payload);
    const name = 'context-archive-' + createHash('sha256').update(JSON.stringify([nodeId ?? null])).update(text).digest('hex');
    const written = await commitFlowDurableMutation(durableContext, () => writeRunResource({
      conversationId, name, idempotencyKey: name, mimeType: 'application/json', kind: 'text',
      data: { text }, producedBy: { source: 'compaction-artifact', nodeId },
    }));
    if ('skipped' in written) throw new Error('The conversation archive could not be stored.');
    return { resourceUri: written.uri, sourceMessageCount };
  };
}

async function partOfNode(uri: string, end?: number): Promise<string> {
  const part = await readRunResourceRange(uri, 0, end ?? Number.MAX_SAFE_INTEGER);
  if (!part) throw new Error(`The archive misses ${uri}.`);
  return part.data.toString('utf8');
}

/** The archive of a chat again among the files of another. The files with messages are copied as they are, only what names them is written anew. */
export async function copyArchive(ranges: readonly ArchiveRange[], from: string, to: string): Promise<{ ranges: ArchiveRange[]; root?: ArchiveNode }> {
  const persist = archiveWriter(to);
  const copyNode = async ({ resourceUri: uri, sourceMessageCount }: ArchiveNode): Promise<ArchiveNode> => {
    if (parseRunResourceUri(uri)?.conversationId !== from) throw new Error(`${uri} is no file of the chat ${from}.`);
    if (await partOfNode(uri, 0) === '[') {
      const copy = await copyRunResourceToConversation({ uri, conversationId: to, idempotencyKey: uri, producedBy: { source: 'compaction-artifact' } });
      if (!copy || 'skipped' in copy) throw new Error(`The archive could not be copied: ${uri}.`);
      return { resourceUri: copy.uri, sourceMessageCount };
    }
    const { children } = JSON.parse(await partOfNode(uri)) as { children: ArchiveNode[] };
    const copied: ArchiveNode[] = [];
    for (const child of children) copied.push(await copyNode(child));
    return persist({ children: copied }, sourceMessageCount);
  };
  const copies: ArchiveRange[] = [];
  for (const range of ranges) copies.push({ ...await copyNode(range), level: range.level });
  return appendToArchive(copies, [], persist);
}
