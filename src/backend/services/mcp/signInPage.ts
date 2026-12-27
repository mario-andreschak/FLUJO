import { probeOAuthSupport } from '@/utils/mcp/oauthProbe';
import { readOAuthChallenge } from './oauth';

/**
 * Whether an app that refused a connection has a sign-in page. What the probe asks on the
 * public internet it never asks in a private network, so an app there counts when its own
 * refusal names where its sign-in is described.
 */
export async function hasSignInPage(serverUrl: string): Promise<boolean> {
  if ((await probeOAuthSupport(serverUrl)).oauthCapable) return true;
  return (await readOAuthChallenge(serverUrl)).resourceMetadataUrl !== undefined;
}
