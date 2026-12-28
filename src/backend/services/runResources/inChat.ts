import { listRunResources } from './index';
import { buildRunResourceUri, parseRunResourceUri, SAFE_ID } from './address';

/** A copied chat has the files of the first one under the same ids, while its words still name the first chat. */
export async function runResourceUriInChat(uri: string, conversationId: string | undefined): Promise<string> {
  const parsed = parseRunResourceUri(uri);
  if (!parsed || !conversationId || !SAFE_ID.test(conversationId) || parsed.conversationId === conversationId) return uri;
  const isHere = (await listRunResources(conversationId)).some(({ id }) => id === parsed.id);
  return isHere ? buildRunResourceUri(conversationId, parsed.id) : uri;
}
