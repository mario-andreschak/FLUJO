import type { StorageKind, StorageUsage } from '@/shared/types/storageUsage';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { diskSpace } from './diskSpace';
import { storedFiles } from './files';

const KIND_OF_FOLDER: ReadonlyArray<readonly [RegExp, StorageKind]> = [
  [/^db\/run-resources\//, 'results'],
  [/^(db\/(history|flow-versions|trash|conversation-trash)|snapshots\/|backups\/)/, 'versions'],
  [/^(db\/(subflow-tasks|conversation-workflows|ultrateam|meeting|mcp-remote-tasks)|ultrateam\/)/, 'helpers'],
  [/^db\/(conversation|search\/|chat-|model-turns|native-|codex-|claude-|antigravity-)|^(?:waiting-responses|kept-app-calls)\//, 'chats'],
  [/^(db\/(persona|role-|behavior-)|userdata\/personas\/)/, 'agentMemory'],
  [/^db\/(planned|scheduler)/, 'automations'],
  [/^db\/statistics\//, 'statistics'],
  [/^(mcp-servers|userdata\/mcp-runtime|packages)\//, 'apps'],
];

export function storageKindOf(name: string): StorageKind {
  const listed = name.replace(/^db\/indexes\//, 'db/');
  return KIND_OF_FOLDER.find(([folder]) => folder.test(listed))?.[1] ?? 'other';
}

export async function storageUsage(): Promise<StorageUsage> {
  const bytes = new Map<StorageKind, number>();
  for await (const { name, size } of storedFiles(getWorkspaceDataDir(), { leaveOutUnreadable: true })) {
    const kind = storageKindOf(name);
    bytes.set(kind, (bytes.get(kind) ?? 0) + size);
  }
  return {
    kinds: [...bytes].map(([kind, used]) => ({ kind, bytes: used })).sort((left, right) => right.bytes - left.bytes),
    disk: await diskSpace(),
  };
}
