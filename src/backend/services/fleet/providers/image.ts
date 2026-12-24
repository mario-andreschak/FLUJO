import fs from 'node:fs/promises';
import path from 'node:path';
import { getAppDir } from '@/utils/paths';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { FleetError } from '../errors';
import { providerHttp } from './request';

/**
 * Cloud machines always run the official image of this FLUJO's own version, pinned by digest when the registry gives
 * one. A version the registry does not have is refused at once (`IMAGE_NOT_PUBLISHED`); a registry that cannot be
 * reached does not stop anything: the tag is used and the machine's own start decides.
 */

export const OFFICIAL_IMAGE_REPOSITORY = 'ghcr.io/mario-andreschak/flujo';

const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
].join(', ');

const REGISTRY_WAIT_MS = 20_000;

export async function flujoVersion(): Promise<string> {
  const text = await retryTransientFileOperation(() => fs.readFile(path.join(getAppDir(), 'package.json'), 'utf8'), { label: 'fleet-version-read' });
  const version = (JSON.parse(text) as { version?: unknown }).version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw FleetError.of('INTERNAL', 'FLUJO cannot tell its own version, so it does not know which image to start.', { detail: String(version) });
  }
  return version;
}

/** The FLUJO version an image reference names (`…/flujo:3.50.4@sha256:…` → `3.50.4`), when its tag is one. */
export function imageVersion(image: string): string | undefined {
  return /:(\d+\.\d+\.\d+)(?:@sha256:[a-f0-9]+)?$/.exec(image.trim())?.[1];
}

function versionParts(version: string): { numbers: number[]; before: string } {
  const [plain] = version.split('+');
  const dash = plain.indexOf('-');
  return { numbers: (dash < 0 ? plain : plain.slice(0, dash)).split('.').map(Number), before: dash < 0 ? '' : plain.slice(dash + 1) };
}

/** Negative when `a` is older than `b`, positive when newer, 0 when equal. `1.0.0-beta.2` comes before `1.0.0`. */
export function compareVersions(a: string, b: string): number {
  const { numbers: left, before: leftBefore } = versionParts(a);
  const { numbers: right, before: rightBefore } = versionParts(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (!leftBefore || !rightBefore) return Number(!leftBefore) - Number(!rightBefore);
  return leftBefore.localeCompare(rightBefore, 'en', { numeric: true });
}

function notPublished(tag: string): FleetError {
  return FleetError.of('IMAGE_NOT_PUBLISHED', `FLUJO ${tag} has no published image yet, so a cloud machine cannot run this version.`, {
    detail: `${OFFICIAL_IMAGE_REPOSITORY}:${tag} does not exist in the registry.`,
    action: 'Use a released FLUJO version, or set FLUJO_FLEET_IMAGE to an image built from this FLUJO (for example with the Dockerfile in FLUJO\'s folder), then try again.',
  });
}

/**
 * `sha256:…` of the image tag; undefined when the registry cannot be reached or gives no digest (the tag alone is used
 * then). Throws `IMAGE_NOT_PUBLISHED` when the registry answers that the tag does not exist.
 */
export async function imageDigest(tag: string, signal?: AbortSignal): Promise<string | undefined> {
  const repository = OFFICIAL_IMAGE_REPOSITORY.replace(/^ghcr\.io\//, '');
  const bounded = signal ? AbortSignal.any([signal, AbortSignal.timeout(REGISTRY_WAIT_MS)]) : AbortSignal.timeout(REGISTRY_WAIT_MS);
  let answer: { status: number; digest: string | null; text: string };
  try {
    const token = await providerHttp({ url: `https://ghcr.io/token?scope=repository:${repository}:pull`, timeoutMs: 10_000, retries: 1, signal: bounded });
    const bearer = token.json && typeof token.json === 'object' ? (token.json as { token?: unknown }).token : undefined;
    if (typeof bearer !== 'string') return undefined;
    const manifest = await providerHttp({
      method: 'HEAD', url: `https://ghcr.io/v2/${repository}/manifests/${tag}`, timeoutMs: 10_000, retries: 1, signal: bounded,
      headers: { authorization: `Bearer ${bearer}`, accept: MANIFEST_TYPES },
    });
    answer = { status: manifest.status, digest: manifest.headers.get('docker-content-digest'), text: manifest.text };
  } catch (error) {
    if (signal?.aborted) throw error;
    return undefined;
  }
  if (answer.status === 404 || /MANIFEST_UNKNOWN|NAME_UNKNOWN/.test(answer.text)) throw notPublished(tag);
  return answer.status === 200 && answer.digest && /^sha256:[a-f0-9]{64}$/.test(answer.digest) ? answer.digest : undefined;
}

/** The image a new or updated machine runs: `FLUJO_FLEET_IMAGE` when set (development), otherwise the official one of this version. */
export async function officialImage(signal?: AbortSignal): Promise<string> {
  const override = process.env.FLUJO_FLEET_IMAGE?.trim();
  if (override) return override;
  const tag = await flujoVersion();
  const digest = await imageDigest(tag, signal);
  return digest ? `${OFFICIAL_IMAGE_REPOSITORY}:${tag}@${digest}` : `${OFFICIAL_IMAGE_REPOSITORY}:${tag}`;
}
