import fs from 'node:fs/promises';
import path from 'node:path';
import { getAppDir } from '@/utils/paths';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { FleetError } from '../errors';
import { providerHttp } from './request';

/** Cloud machines always run the official image of this FLUJO's own version, pinned by digest when the registry gives one. */

export const OFFICIAL_IMAGE_REPOSITORY = 'ghcr.io/mario-andreschak/flujo';

const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
].join(', ');

export async function flujoVersion(): Promise<string> {
  const text = await retryTransientFileOperation(() => fs.readFile(path.join(getAppDir(), 'package.json'), 'utf8'), { label: 'fleet-version-read' });
  const version = (JSON.parse(text) as { version?: unknown }).version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw FleetError.of('INTERNAL', 'FLUJO cannot tell its own version, so it does not know which image to start.', { detail: String(version) });
  }
  return version;
}

/** `sha256:…` of the image tag, or undefined when the registry does not answer (the tag alone is used then). */
export async function imageDigest(tag: string, signal?: AbortSignal): Promise<string | undefined> {
  const repository = OFFICIAL_IMAGE_REPOSITORY.replace(/^ghcr\.io\//, '');
  try {
    const token = await providerHttp({ url: `https://ghcr.io/token?scope=repository:${repository}:pull`, timeoutMs: 10_000, retries: 1, signal });
    const bearer = token.json && typeof token.json === 'object' ? (token.json as { token?: unknown }).token : undefined;
    if (typeof bearer !== 'string') return undefined;
    const manifest = await providerHttp({
      method: 'HEAD', url: `https://ghcr.io/v2/${repository}/manifests/${tag}`, timeoutMs: 10_000, retries: 1, signal,
      headers: { authorization: `Bearer ${bearer}`, accept: MANIFEST_TYPES },
    });
    const digest = manifest.headers.get('docker-content-digest');
    return manifest.status === 200 && digest && /^sha256:[a-f0-9]{64}$/.test(digest) ? digest : undefined;
  } catch {
    return undefined;
  }
}

/** The image a new machine runs: `FLUJO_FLEET_IMAGE` when set (development), otherwise the official one of this version. */
export async function officialImage(signal?: AbortSignal): Promise<string> {
  const override = process.env.FLUJO_FLEET_IMAGE?.trim();
  if (override) return override;
  const tag = await flujoVersion();
  const digest = await imageDigest(tag, signal);
  return digest ? `${OFFICIAL_IMAGE_REPOSITORY}:${tag}@${digest}` : `${OFFICIAL_IMAGE_REPOSITORY}:${tag}`;
}
