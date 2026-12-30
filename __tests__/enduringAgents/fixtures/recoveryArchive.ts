import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inspectPersonaRecoveryFiles as inspectFiles, validatePersonaRecoveryArchive as validateFiles,
} from '@/backend/services/enduringAgents/personaRecoveryArchive';
import { capturePersonaRecovery as capture, type PersonaRecoveryCaptureOptions } from '@/backend/services/enduringAgents/personaRecoveryCapture';
import { planPersonaRecoveryRestore as plan } from '@/backend/services/enduringAgents/personaRecoveryPlan';
import { previewPersonaRecovery as preview, restorePersonaRecovery as restore, type PersonaRecoveryRestoreOptions } from '@/backend/services/enduringAgents/personaRecoveryRestore';
import { openPersonaRecoveryZip, personaRecoveryBytes, personaRecoveryFile, PersonaRecoveryPaths } from '@/backend/services/enduringAgents/personaRecoveryZip';
import { blobZipInput } from '@/backend/utils/zip/zipReader';
import { ZipWriter } from '@/backend/utils/zip/zipWriter';

/** Small recovery archives in memory, for tests that look into them and change them. */
export interface RecoveryEntry { path: string; bytes: Buffer }

const asFiles = (entries: readonly RecoveryEntry[]) => entries.map(entry => personaRecoveryFile(entry.path, entry.bytes));

async function withArchive<T>(look: (file: string) => Promise<T>, bytes?: Buffer): Promise<T> {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-recovery-'));
  const file = path.join(folder, 'archive.zip');
  try {
    if (bytes) await fs.writeFile(file, bytes);
    return await look(file);
  } finally { await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

export const capturePersonaRecovery = (options?: PersonaRecoveryCaptureOptions) =>
  withArchive(async file => ({ ...await capture(file, options), bytes: await fs.readFile(file) }));

export async function encodePersonaRecoveryZip(entries: readonly RecoveryEntry[]): Promise<Buffer> {
  const paths = new PersonaRecoveryPaths();
  const written: Buffer[] = [];
  let position = 0;
  const zip = new ZipWriter({
    get position() { return position; },
    async write(bytes) { written.push(Buffer.from(bytes)); position += bytes.length; },
  });
  for (const entry of entries) {
    paths.reserve(entry.path);
    await zip.file(entry.path, entry.bytes);
  }
  await zip.finish();
  return Buffer.concat(written);
}

export async function decodePersonaRecoveryZip(bytes: Buffer): Promise<RecoveryEntry[]> {
  const files = await openPersonaRecoveryZip(blobZipInput(new Blob([new Uint8Array(bytes)])));
  return Promise.all(files.map(async file => ({ path: file.path, bytes: await personaRecoveryBytes(file) })));
}

export const inspectPersonaRecoveryFiles = (entries: readonly RecoveryEntry[], workspace: string) => inspectFiles(asFiles(entries), workspace);

export async function validatePersonaRecoveryArchive(entries: readonly RecoveryEntry[]) {
  return { ...await validateFiles(asFiles(entries)), files: [...entries] };
}

export const planPersonaRecoveryRestore = (bytes: Buffer, destination: string) =>
  withArchive(async file => {
    const { close, ...planned } = await plan(file, destination);
    await close();
    return planned;
  }, bytes);

export const previewPersonaRecovery = (bytes: Buffer, destination: string) => withArchive(file => preview(file, destination), bytes);

export const restorePersonaRecovery = (bytes: Buffer, destination: string, options?: PersonaRecoveryRestoreOptions) =>
  withArchive(file => restore(file, destination, options), bytes);
