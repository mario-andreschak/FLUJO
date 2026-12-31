import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { listRunResources } from './index';
import { buildRunResourceUri, parseRunResourceUri, SAFE_ID } from './address';

/** A copied chat has the files of the first one under the same ids, while its words still name the first chat. */
export async function runResourceUriInChat(uri: string, conversationId: string | undefined): Promise<string> {
  const parsed = parseRunResourceUri(uri);
  if (!parsed) return uri;
  for (const place of [conversationId, ...(getHarnessExecution()?.sourceConversations ?? [])]) {
    if (!place || !SAFE_ID.test(place)) continue;
    if (parsed.conversationId === place) return uri;
    if ((await listRunResources(place)).some(({ id }) => id === parsed.id)) return buildRunResourceUri(place, parsed.id);
  }
  return uri;
}
