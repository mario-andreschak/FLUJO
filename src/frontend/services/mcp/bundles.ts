/**
 * Browser side of installing an MCP bundle (.mcpb) file (#1230): send the file
 * in parts and have it reviewed, then add it with the reviewed digest and the
 * settings.
 */
import { UploadDiskFullError, uploadInParts } from '@/frontend/utils/uploadInParts';
import type {
  McpbInstallResult,
  McpbReview,
  McpbUserConfigValue,
} from '@/shared/types/mcp/mcpb';
import type { WaitingBundle } from './waitingBundles';
import { request, RequestError } from '@/frontend/utils/request';

/** `.dxt` is the old name of the same format. */
export function isMcpbFileName(name: string): boolean {
  return /\.(mcpb|dxt)$/i.test(name.trim());
}

export const isDiskFull = (error: unknown): boolean =>
  error instanceof UploadDiskFullError || (error instanceof RequestError && error.code === 'disk-full');

const send = <T>(body: unknown): Promise<T> => request('/api/mcp/bundles', 'POST', body);

/** Sends what FLUJO does not have yet of the file, and asks what is in it. */
export async function reviewBundle({ id, file }: WaitingBundle, options: { signal: AbortSignal; onProgress: (received: number) => void }): Promise<McpbReview> {
  await uploadInParts(file, '', { id, ...options });
  return send({ action: 'review', uploadId: id });
}

export const installBundle = (
  id: string,
  input: { reviewedDigest: string; serverName: string; userConfig: Record<string, McpbUserConfigValue> },
): Promise<McpbInstallResult> => send({ action: 'install', uploadId: id, ...input });
