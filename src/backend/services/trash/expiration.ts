import { removeMcpbServerFiles } from '@/backend/services/mcp/mcpb/files';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { StoredTrashItem } from './index';

function deletedServer(item: StoredTrashItem): MCPServerConfig | undefined {
  if (item.kind !== 'mcp-server' || !item.payload || typeof item.payload !== 'object') return undefined;
  const payload = item.payload as { item?: unknown };
  return payload.item && typeof payload.item === 'object'
    ? payload.item as MCPServerConfig
    : undefined;
}

export async function discardExpiredTrashPayload(item: StoredTrashItem): Promise<void> {
  await removeMcpbServerFiles(deletedServer(item));
}
