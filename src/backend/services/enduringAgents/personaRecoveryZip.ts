import { constants } from 'node:buffer';
import { createHash } from 'node:crypto';
import { CONVERSATION_FILE_FOLDERS } from '@/backend/execution/flow/conversationFiles';
import { FILE_TYPE } from '@/backend/utils/zip/zipFormat';
import { readZipMembers, zipMemberChunks, type ZipInput } from '@/backend/utils/zip/zipReader';
import { PersonaRecoveryError } from './personaRecoveryError';
import { WHOLE_RECORDS_FOLDER } from './wholeRecords';

/** One file of a recovery archive. Its content is read when it is needed, so the size of the archive does not matter. */
export interface PersonaRecoveryFile {
  path: string;
  /** Left out for what is put together while it is read. */
  size?: number;
  chunks(): AsyncIterable<Buffer>;
}

const ROOTS = new Set(['records', 'flows', 'flow-versions', CONVERSATION_FILE_FOLDERS.states,
  CONVERSATION_FILE_FOLDERS.logs, CONVERSATION_FILE_FOLDERS.summaries, 'model-turns', 'home', 'evidence', WHOLE_RECORDS_FOLDER]);
const TYPE_BITS = 0o170000;

export const personaRecoveryFile = (path: string, bytes: Buffer): PersonaRecoveryFile => ({
  path, size: bytes.length, chunks: async function* () { yield bytes; },
});

/** The whole content of a file that is one record. More than one text can hold is none. */
export async function personaRecoveryBytes({ path, chunks }: PersonaRecoveryFile): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of chunks()) {
    size += part.length;
    if (size > constants.MAX_STRING_LENGTH) throw new PersonaRecoveryError(`Recovery file ${path} is not a record.`);
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** Tells how many bytes went through so far. */
export async function* noted(chunks: AsyncIterable<Buffer>, note: (bytes: number) => void): AsyncGenerator<Buffer> {
  let bytes = 0;
  for await (const chunk of chunks) {
    yield chunk;
    note(bytes += chunk.length);
  }
}

export async function personaRecoveryDigest({ chunks }: PersonaRecoveryFile): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const part of chunks()) {
    hash.update(part);
    bytes += part.length;
  }
  return { bytes, sha256: hash.digest('hex') };
}

/** A file or folder name that every system can store. */
export function isPortableName(name: string): boolean {
  return Boolean(name) && name === name.normalize('NFC') && !/[\u0000-\u001f\u007f:<>"|?*\\]/.test(name)
    && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

export function validatePersonaRecoveryZipPath(name: string): string {
  const parts = name.split('/');
  if (!parts.every(isPortableName)
    || (name !== 'persona-recovery-manifest.json' && (!ROOTS.has(parts[0]) || parts.length < 2))) {
    throw new PersonaRecoveryError('Persona recovery contains an unsafe or unsupported path.');
  }
  return name;
}

/** The names of one archive. On a computer that does not tell large from small letters, no two may be the same. */
export class PersonaRecoveryPaths {
  private readonly files = new Set<string>();
  private readonly folders = new Set<string>();

  reserve(name: string): void {
    const key = validatePersonaRecoveryZipPath(name).toLowerCase();
    const parts = key.split('/');
    const parents = parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'));
    if (this.files.has(key) || this.folders.has(key) || parents.some(parent => this.files.has(parent))) {
      throw new PersonaRecoveryError('Persona recovery contains duplicate or conflicting paths.');
    }
    parents.forEach(parent => this.folders.add(parent));
    this.files.add(key);
  }
}

/** Byte container only: callers must subsequently validate the manifest and full record/artifact graph. */
export async function openPersonaRecoveryZip(input: ZipInput): Promise<PersonaRecoveryFile[]> {
  const members = await readZipMembers(input);
  const paths = new PersonaRecoveryPaths();
  let end = 0;
  for (const member of [...members].sort((left, right) => left.offset - right.offset)) {
    if (member.offset !== end || member.directory || ![0, FILE_TYPE].includes(member.mode & TYPE_BITS)) {
      throw new PersonaRecoveryError('Persona recovery contains something other than files.');
    }
    end = member.end;
  }
  for (const { name } of members) paths.reserve(name);
  return members.map(member => ({ path: member.name, size: member.size, chunks: () => zipMemberChunks(input, member) }));
}
