/**
 * Browser side of installing an MCP bundle (.mcpb) file (#1230): send the file
 * in parts and have it reviewed, then add it with the reviewed digest and the
 * settings.
 */
import { UploadDiskFullError, uploadInParts } from '@/frontend/utils/uploadInParts';
import type {
  McpbErrorBody,
  McpbErrorCode,
  McpbInstallResult,
  McpbReview,
  McpbUserConfigValue,
} from '@/shared/types/mcp/mcpb';
import type { WaitingBundle } from './waitingBundles';

/** `.dxt` is the old name of the same format. */
export function isMcpbFileName(name: string): boolean {
  return /\.(mcpb|dxt)$/i.test(name.trim());
}

export class McpbRequestError extends Error {
  constructor(message: string, readonly code?: McpbErrorCode, readonly fields: string[] = []) {
    super(message);
    this.name = 'McpbRequestError';
  }
}

export const isDiskFull = (error: unknown): boolean =>
  error instanceof UploadDiskFullError || (error instanceof McpbRequestError && error.code === 'disk-full');

async function send<T>(body: unknown): Promise<T> {
  const response = await fetch('/api/mcp/bundles', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const answer: unknown = await response.json().catch(() => undefined);
  if (response.ok) return answer as T;
  const { error, code, fields } = (answer ?? {}) as Partial<McpbErrorBody>;
  throw new McpbRequestError(error ?? String(response.status), code, fields);
}

/** Sends what FLUJO does not have yet of the file, and asks what is in it. */
export async function reviewBundle({ id, file }: WaitingBundle, options: { signal: AbortSignal; onProgress: (received: number) => void }): Promise<McpbReview> {
  await uploadInParts(file, '', { id, ...options });
  return send({ action: 'review', uploadId: id });
}

export const installBundle = (
  id: string,
  input: { reviewedDigest: string; serverName: string; userConfig: Record<string, McpbUserConfigValue> },
): Promise<McpbInstallResult> => send({ action: 'install', uploadId: id, ...input });
