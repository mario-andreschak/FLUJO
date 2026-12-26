import { Buffer } from 'node:buffer';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { shortTurn } from '@/utils/shortTurn';
import { toolCalls } from './turns';

/** `read_resource` search reads each stored file with a 16 MiB ceiling; smaller leaves keep every read well inside it. */
export const MAX_LEAF_BYTES = 4 * 1024 * 1024;
/** Search accepts at most this many children per tree node. */
export const MAX_CHILDREN = 32;

export interface ArchiveNode {
  resourceUri: string;
  /** Archived entries under this node; one message larger than a leaf is several entries. */
  sourceMessageCount: number;
}

/** One balanced subtree of the archive; 32 of the same level merge into one of the next. */
export interface ArchiveRange extends ArchiveNode {
  level: number;
}

export type ArchiveEntry = {
  id: string;
  role: string;
  content: unknown;
  tool_calls?: unknown;
  tool_call_id?: string;
  timestamp?: number;
  part?: number;
};

/** Writes one immutable tree node (a list of entries or of children) and returns where it is. */
export type PersistArchiveNode = (payload: ArchiveEntry[] | { children: ArchiveNode[] }, sourceMessageCount: number) => Promise<ArchiveNode>;

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8') + 1;
}

function flatText(message: FlujoChatMessage): string {
  const content = message.content;
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.map(part => part && typeof part === 'object' && 'text' in part && typeof part.text === 'string'
      ? part.text : `[${String((part as { type?: unknown })?.type ?? 'part')}]`).join('\n')
    : '';
  const calls = toolCalls(message).length
    ? `\n${JSON.stringify(toolCalls(message).map(call => ({ id: call.id, name: call.function.name, arguments: call.function.arguments })))}`
    : '';
  return text + calls;
}

/** Text cut into pieces that each serialize to at most `maxBytes`. */
function slices(text: string, maxBytes: number): string[] {
  const out: string[] = [];
  let at = 0;
  let size = Math.max(1, Math.floor(maxBytes / 4));
  while (at < text.length) {
    let piece = text.slice(at, at + size);
    while (piece.length > 1 && bytesOf(piece) > maxBytes) piece = piece.slice(0, Math.floor(piece.length / 2));
    out.push(piece);
    at += piece.length;
    size = Math.max(size, piece.length);
  }
  return out.length ? out : [''];
}

/** A chat message as archive entries, each with its size: itself, or its text in parts when it is larger than a leaf. */
function archiveEntries(message: FlujoChatMessage): Array<{ entry: ArchiveEntry; size: number }> {
  const whole: ArchiveEntry = {
    id: message.id,
    role: message.role,
    content: message.content,
    ...(toolCalls(message).length ? { tool_calls: toolCalls(message) } : {}),
    ...(message.role === 'tool' ? { tool_call_id: message.tool_call_id } : {}),
    ...(message.timestamp ? { timestamp: message.timestamp } : {}),
  };
  const budget = MAX_LEAF_BYTES - 1_024;
  const size = bytesOf(whole);
  if (size <= budget) return [{ entry: whole, size }];
  return slices(flatText(message), budget - 512).map((content, part) => {
    const entry = {
      id: message.id,
      role: message.role,
      content,
      ...(message.role === 'tool' ? { tool_call_id: message.tool_call_id } : {}),
      ...(message.timestamp ? { timestamp: message.timestamp } : {}),
      part,
    };
    return { entry, size: bytesOf(entry) };
  });
}

async function writeLeaves(messages: readonly FlujoChatMessage[], persist: PersistArchiveNode): Promise<ArchiveNode[]> {
  const leaves: ArchiveNode[] = [];
  let chunk: ArchiveEntry[] = [];
  let bytes = 2;
  for (const message of messages) {
    await shortTurn();
    for (const { entry, size } of archiveEntries(message)) {
      if (chunk.length && bytes + size > MAX_LEAF_BYTES) {
        leaves.push(await persist(chunk, chunk.length));
        chunk = [];
        bytes = 2;
      }
      chunk.push(entry);
      bytes += size;
    }
  }
  if (chunk.length) leaves.push(await persist(chunk, chunk.length));
  return leaves;
}

async function parentsOf(nodes: readonly ArchiveNode[], persist: PersistArchiveNode): Promise<ArchiveNode[]> {
  const parents: ArchiveNode[] = [];
  for (let index = 0; index < nodes.length; index += MAX_CHILDREN) {
    const group = nodes.slice(index, index + MAX_CHILDREN);
    parents.push(group.length === 1 ? group[0] : await persist({ children: group },
      group.reduce((sum, child) => sum + child.sourceMessageCount, 0)));
  }
  return parents;
}

/** Messages as one balanced tree, at most 32 children per node. */
export async function writeArchiveTree(messages: readonly FlujoChatMessage[], persist: PersistArchiveNode): Promise<ArchiveNode | undefined> {
  let nodes = await writeLeaves(messages, persist);
  if (!nodes.length) return undefined;
  while (nodes.length > 1) nodes = await parentsOf(nodes, persist);
  return nodes[0];
}

/**
 * Adds newly folded messages to an archive without rewriting what is stored:
 * the new messages become one subtree, subtrees merge like a binary counter in
 * base 32, and only the small top of the tree is written again. Search stays
 * a balanced walk however many times history is folded.
 */
export async function appendToArchive(
  ranges: readonly ArchiveRange[],
  messages: readonly FlujoChatMessage[],
  persist: PersistArchiveNode,
): Promise<{ ranges: ArchiveRange[]; root?: ArchiveNode }> {
  const added = await writeArchiveTree(messages, persist);
  const next = [...ranges];
  if (added) next.push({ ...added, level: 0 });
  while (next.length >= MAX_CHILDREN) {
    const tail = next.slice(-MAX_CHILDREN);
    if (!tail.every(range => range.level === tail[0].level)) break;
    const merged = await persist({ children: tail.map(({ resourceUri, sourceMessageCount }) => ({ resourceUri, sourceMessageCount })) },
      tail.reduce((sum, range) => sum + range.sourceMessageCount, 0));
    next.splice(-MAX_CHILDREN, MAX_CHILDREN, { ...merged, level: tail[0].level + 1 });
  }
  if (!next.length) return { ranges: next };
  let top: ArchiveNode[] = next.map(({ resourceUri, sourceMessageCount }) => ({ resourceUri, sourceMessageCount }));
  while (top.length > 1) top = await parentsOf(top, persist);
  return { ranges: next, root: top[0] };
}
