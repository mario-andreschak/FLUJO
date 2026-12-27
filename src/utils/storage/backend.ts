import { assertBundledFlujoWorkloadEffectCurrent } from '@/backend/services/security/bundledFlujoWorkload';
import { constants, promises as fs, type BigIntStats } from 'fs';
import path from 'path';
import { randomUUID, createHash } from 'node:crypto';
import { withConversationLogReadAdmission } from '@/backend/execution/flow/conversationLogReadAdmission';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS, inParallel } from '@/utils/inParallel';
import { readAhead } from '@/utils/readAhead';
import { lookAtNamedFile, PlainFileReadError, readPlainFile, sameFile } from '@/utils/readPlainFile';
import { savingInto } from '@/utils/diskRoom';
import { isNotThere, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { noteFileChanged, noteFileOfAnswer } from '@/utils/unchangedAnswer';
import { assertLocksOf, folderMemoryOf, lockedFilesOf, pieceHere, readUnderLock, withPiece, type FileToSave, type Piece } from './lockedFiles';
import { openPersonaRecordFolder, readPersonaRecordText, type PersonaRecordText } from './readPersonaRecord';
import { PersonaShardIdentityError } from './personaShardIdentity';
import { StorageKey } from '../../shared/types/storage';
import { tellStoredChange, type FileMark } from './storedChanges';
import { readSavedSettings, settingsToSave } from '@/shared/config/savedSettings';
import { FILE_RECORD_ID_RULE } from '@/shared/recordId';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { assertCredentialStoreReady } from '@/utils/encryption/credentialMigrationState';
import { withWorkspaceMutation, assertWorkspaceMutationOwned } from '@/backend/services/workspace/workspaceMutationGate';
import { publishConversation, conversationJsonChunks, recordConversationSnapshotCommit,
  fenceConversationPublication, retryConversationPublication } from '@/backend/execution/flow/conversationPublication';
import { withConversationPublicationIntent, conversationPublicationIO } from '@/backend/execution/flow/conversationPublicationIO';
import { canonicalRealpath } from '../realpath';
import { lookAtFolderToWrite } from './folderToWrite';
import { SharedFreshChecks } from '../sharedFreshCheck';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { aSave } from '@/utils/savesUnderWay';
import { inShortTurns } from '@/utils/shortTurn';

const log = createLogger('utils/storage/backend');

// Current storage directory. Resolved from the data dir (see utils/paths) so a
// packaged install (npm/Docker) can keep db/ outside the read-only app install;
// defaults to the app dir, so a git checkout is unchanged (<repo>/db).
//
// Workspaces (#406): db/ now lives inside the SELECTED workspace, i.e.
// <data root>/workspaces/<workspace>/db. These are deliberately functions, not
// module-level constants: the workspace is per-request ambient context, so a
// constant captured at import time would pin the whole process to whichever
// workspace happened to be resolved first.
const storageDir = () => path.join(getWorkspaceDataDir(), 'db');
// Old storage directory (for checking). Pre-dates both the data dir and
// workspaces, so it stays at the installation root.
const oldStorageDir = () => path.join(getDataDir(), '.next', 'storage');
const getFilePath = (key: StorageKey) => path.join(storageDir(), `${key}.json`);

/** These say what is allowed here. Losing one of the files never quietly allows more: a copy of it lies beside it. */
const KEPT_TWICE: ReadonlySet<StorageKey> = new Set([
  StorageKey.SPEECH_SETTINGS, StorageKey.AGENT_PERMISSIONS, StorageKey.TOOL_PERMISSIONS, StorageKey.SHARED_VALUE_PLACES,
]);
const copyOf = (filePath: string) => `${filePath}.bak`;

// Ensure storage directory exists
async function ensureStorageDir() {
  const STORAGE_DIR = storageDir();
  const OLD_STORAGE_DIR = oldStorageDir();
  try {
    await fs.access(STORAGE_DIR);
    log.verbose(`Storage directory exists: ${STORAGE_DIR}`); // Changed to verbose
  } catch {
    log.debug(`Creating storage directory: ${STORAGE_DIR}`); // Changed to debug
    await fs.mkdir(STORAGE_DIR, { recursive: true });
  }
  
  // Check if old storage directory exists and log a warning
  try {
    await fs.access(OLD_STORAGE_DIR);
    log.warn(`Old storage directory found: ${OLD_STORAGE_DIR}. This may cause data inconsistency issues.`); // Changed to warn
  } catch {
    // Old directory doesn't exist, which is good
  }
}

/**
 * Verify storage system initialization and integrity
 * This should be called during application startup
 */
export async function verifyStorage(): Promise<void> {
  log.debug('Verifying storage system initialization'); // Changed to debug
  
  // Ensure storage directory exists
  await ensureStorageDir();
  
  // Check each storage key
  for (const key of Object.values(StorageKey)) {
    try {
      const filePath = getFilePath(key);
      let exists = false;
      
      try {
        await fs.access(filePath);
        exists = true;
      } catch {
        // File doesn't exist yet, which is normal for new installations
      }
      
      log.debug(`Storage check: ${key} - ${exists ? 'File exists' : 'File does not exist yet'}`); // Changed to debug
      
      // Check if the file exists in the old location but not in the new location
      const oldFilePath = path.join(oldStorageDir(), `${key}.json`);
      try {
        await fs.access(oldFilePath);
        if (!exists) {
          log.warn(`Found ${key} in old storage location but not in new location. This may cause data loss.`);
        } else {
          log.warn(`Found ${key} in both old and new storage locations. This may cause data inconsistency.`);
        }
      } catch {
        // File doesn't exist in old location, which is expected
      }
      if (KEPT_TWICE.has(key)) await keepTwice(key);
    } catch (error) {
      log.error(`Storage verification failed for ${key}:`, error);
    }
  }
  
  log.debug('Storage verification completed'); // Changed to debug
}

// --- Crash/race-safe writes ------------------------------------------------
// A plain fs.writeFile truncates the target before writing, so a crash or two
// concurrent writes can leave a half-written or empty file on disk — which the
// reader then chokes on ("Unexpected end of JSON input"). To avoid that we:
//   1. Write to a unique temp file in the same directory, then rename it onto
//      the target. rename() is atomic within a filesystem, so a reader always
//      sees either the previous complete file or the new complete one.
//   2. Serialize writes per key with an in-process promise chain, so two
//      concurrent saveItem calls for the same key can't interleave their
//      temp-file/rename steps (last write wins cleanly).

// Per-key write chains so same-key writes run one at a time. Different keys
// still write concurrently. Next bundles this module more than once; all copies
// share the chains, or a change read in one would undo a save of another.
const chainHost = globalThis as typeof globalThis & { __flujoWriteChainsV1?: Map<string, Promise<unknown>> };
const writeChains = chainHost.__flujoWriteChainsV1 ??= new Map();

/** Reads a stored file, waiting out a short-lived lock by antivirus, the indexer or a writer's rename. */
async function readStoredText(filePath: string): Promise<string> {
  noteFileOfAnswer(filePath);
  const text = await readUnderLock(filePath, () => retryTransientFileOperation(() => fs.readFile(filePath, 'utf8'), { label: 'storage-read' })
    .catch(error => { if (isNotThere(error)) return null; throw error; }));
  if (text === null) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${filePath}'`), { code: 'ENOENT' });
  return text;
}

/** What a stored file holds, or undefined when there is none. A data folder that cannot be reached is an error, never "none". */
async function readStoredTextIfThere(filePath: string): Promise<string | undefined> {
  try {
    return await readStoredText(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await ensureStorageDir();
  return undefined;
}

type ConversationJson = { conversation: true; value: unknown };

/** The same numbers `fs.stat` gives for the file. */
function markOf({ mtimeNs, size }: BigIntStats): FileMark {
  const second = BigInt(1_000_000_000);
  return { mtimeMs: Number(mtimeNs / second) * 1000 + Number(mtimeNs % second) / 1_000_000, size: Number(size) };
}

interface SafeFolder { path: string; stats: BigIntStats; canonical: string }

async function openFolderToWrite(folder: string): Promise<SafeFolder> {
  const stats = await lookAtFolderToWrite(folder);
  const canonical = await canonicalRealpath(folder);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error('Atomic write parent is unsafe');
  return { path: folder, stats, canonical };
}

class WrittenFileChangedError extends Error {}

/** Whether the temporary file is still the one that was written, in the folder it was written into. */
async function assertUnchangedBeforeRename(tmpPath: string, owned: BigIntStats | undefined, folder?: SafeFolder): Promise<void> {
  const [fileWitness, parentWitness, canonicalWitness] = await Promise.allSettled([
    fs.lstat(tmpPath, { bigint: true }),
    folder && fs.lstat(folder.path, { bigint: true }),
    folder && canonicalRealpath(folder.path),
  ]);
  if (fileWitness.status === 'rejected') throw fileWitness.reason;
  if (parentWitness.status === 'rejected') throw parentWitness.reason;
  if (canonicalWitness.status === 'rejected') throw canonicalWitness.reason;
  const current = fileWitness.value;
  const parent = parentWitness.value;
  if (!owned || !current.isFile() || current.isSymbolicLink() || current.nlink !== BigInt(1)
      || current.dev !== owned.dev || current.ino !== owned.ino || current.size !== owned.size
      || current.mtimeNs !== owned.mtimeNs || current.ctimeNs !== owned.ctimeNs
      || current.mode !== owned.mode || current.uid !== owned.uid || current.gid !== owned.gid
      || (folder && (!parent!.isDirectory() || parent!.isSymbolicLink() || parent!.dev !== folder.stats.dev
      || parent!.ino !== folder.stats.ino || parent!.mode !== folder.stats.mode || parent!.uid !== folder.stats.uid
      || parent!.gid !== folder.stats.gid || canonicalWitness.value !== folder.canonical))) {
    throw new WrittenFileChangedError('Atomic write file or parent changed');
  }
}

async function removeOwnTemporaryFile(tmpPath: string, owned: BigIntStats | undefined): Promise<void> {
  try {
    const current = await fs.lstat(tmpPath, { bigint: true });
    if (owned && current.isFile() && !current.isSymbolicLink() && current.dev === owned.dev && current.ino === owned.ino) await fs.unlink(tmpPath);
  } catch { /* never clean up an unowned replacement */ }
}

export async function writeFileAtomic(filePath: string, content: string | Iterable<Uint8Array> | ConversationJson, assertCurrent?: () => Promise<void>): Promise<FileMark> {
  const snapshot = typeof content === 'object' && 'conversation' in content ? content : undefined;
  let authorityFailed = false;
  let authorityFailure: unknown;
  const authority = async (task: () => Promise<void>) => {
    try { await task(); } catch (error) { authorityFailed = true; authorityFailure = error; throw error; }
  };
  const io = <T>(task: () => Promise<T>) => snapshot ? conversationPublicationIO(task) : task();
  await assertCredentialStoreReady(filePath);
  const dirPath = path.dirname(filePath);
  return savingInto(dirPath, () => withWorkspaceMutation(async () => {
    await assertCredentialStoreReady(filePath);
    await authority(() => assertWorkspaceMutationOwned());
    await authority(() => assertBundledFlujoWorkloadEffectCurrent());
    if (assertCurrent) {
      await authority(() => assertCurrent());
      await authority(() => assertWorkspaceMutationOwned());
      await authority(() => assertBundledFlujoWorkloadEffectCurrent());
    }
    const folder = await io(() => openFolderToWrite(dirPath));
    const { stats: directory, canonical: canonicalDirectory } = folder;
    // Temp file lives next to the target (same filesystem) so rename is atomic.
    const tmpPath = `${filePath}.tmp.${randomUUID()}`;
    let created = false;
    let owned: BigIntStats | undefined;
    let renameStarted = false;
    let published = false;
    let closeUncertain = false;
    let publicationHash: string | undefined;
    try {
      await authority(() => assertWorkspaceMutationOwned());
      await authority(() => assertBundledFlujoWorkloadEffectCurrent());
      if (assertCurrent) {
        await authority(() => assertCurrent());
        await authority(() => assertWorkspaceMutationOwned());
        await authority(() => assertBundledFlujoWorkloadEffectCurrent());
      }
      const handle = await fs.open(tmpPath, 'wx', 0o600);
      created = true;
      try {
        owned = await handle.stat({ bigint: true });
        await authority(() => assertWorkspaceMutationOwned());
        await authority(() => assertBundledFlujoWorkloadEffectCurrent());
        if (assertCurrent) {
          await authority(() => assertCurrent());
          await authority(() => assertWorkspaceMutationOwned());
          await authority(() => assertBundledFlujoWorkloadEffectCurrent());
        }
        if (!snapshot) await handle.writeFile(content as string | Iterable<Uint8Array>);
        else {
          let position = 0;
          const hash = createHash('sha256');
          for (const bytes of conversationJsonChunks([snapshot.value], false)) {
            hash.update(bytes);
            let offset = 0;
            while (offset < bytes.length) {
              const result = await handle.write(bytes, offset, bytes.length - offset, position + offset);
              if (!result.bytesWritten) throw new Error('Conversation snapshot made no write progress');
              offset += result.bytesWritten;
            }
            position += bytes.length;
          }
          publicationHash = hash.digest('hex');
        }
        await authority(() => assertWorkspaceMutationOwned());
        await aSave(() => handle.sync());
        await authority(() => assertWorkspaceMutationOwned());
        owned = await handle.stat({ bigint: true });
      } catch (error) {
        try { await handle.close(); } catch {
          closeUncertain = true;
          if (snapshot) fenceConversationPublication('snapshot descriptor closure is uncertain', undefined, true);
        }
        throw error;
      }
      if (!closeUncertain) {
        try { await handle.close(); } catch (error) {
          closeUncertain = true;
          if (snapshot) throw fenceConversationPublication('snapshot descriptor closure is uncertain', error, true);
          throw error;
        }
      }
      await replaceFileWithRetry(tmpPath, filePath, { label: 'storage-replace', beforeAttempt: async () => {
        await assertUnchangedBeforeRename(tmpPath, owned, folder);
        await authority(() => assertWorkspaceMutationOwned());
        await authority(() => assertBundledFlujoWorkloadEffectCurrent());
        if (assertCurrent) {
          await authority(() => assertCurrent());
          await authority(() => assertWorkspaceMutationOwned());
          await authority(() => assertBundledFlujoWorkloadEffectCurrent());
        }
        renameStarted = true;
      } });
      created = false;
      published = true;
      if (snapshot) recordConversationSnapshotCommit();
      await authority(() => assertWorkspaceMutationOwned());
      return markOf(owned);
    } catch (error) {
      if (snapshot && renameStarted && !published && owned) {
        // A rejected rename/acknowledgement can follow an actual commit. Only
        // exact owned identities distinguish committed from not committed.
        const readIdentity = async (filename: string) => {
          try { return await fs.lstat(filename, { bigint: true }); }
          catch (failure) { if ((failure as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw failure; }
        };
        try {
          const currentParent = await fs.lstat(dirPath, { bigint: true });
          const currentCanonicalParent = await canonicalRealpath(dirPath);
          if (!currentParent.isDirectory() || currentParent.isSymbolicLink()
            || currentParent.dev !== directory.dev || currentParent.ino !== directory.ino
            || currentCanonicalParent !== canonicalDirectory) throw new Error('Snapshot commit parent changed');
          const destination = await readIdentity(filePath);
          const temporary = await readIdentity(tmpPath);
          const matches = (current: BigIntStats | undefined) => current?.isFile() && !current.isSymbolicLink()
            && current.nlink === BigInt(1) && current.dev === owned!.dev && current.ino === owned!.ino && current.size === owned!.size;
          if (matches(destination)) {
            // A rejected rename needs both the owned inode and exact bytes,
            // read through the descriptor rather than a second whole string.
            const reader = await fs.open(filePath, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
            let readFailure: unknown;
            try {
              const before = await reader.stat({ bigint: true });
              if (!matches(before) || before.mtimeNs !== destination!.mtimeNs || before.ctimeNs !== destination!.ctimeNs) throw new Error('Snapshot readback identity changed');
              const buffer = Buffer.alloc(64 * 1024), hash = createHash('sha256');
              let position = 0;
              while (position < Number(owned.size)) {
                const { bytesRead } = await reader.read(buffer, 0, Math.min(buffer.length, Number(owned.size) - position), position);
                if (!bytesRead) throw new Error('Snapshot readback ended early');
                position += bytesRead; hash.update(buffer.subarray(0, bytesRead));
              }
              const after = await reader.stat({ bigint: true });
              const named = await fs.lstat(filePath, { bigint: true });
              if (!matches(after) || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs
                || !matches(named) || named.mtimeNs !== after.mtimeNs || named.ctimeNs !== after.ctimeNs
                || hash.digest('hex') !== publicationHash) throw new Error('Snapshot readback bytes changed');
            } catch (error) { readFailure = error; throw error; }
            finally {
              try { await reader.close(); }
              catch (error) {
                const uncertain = fenceConversationPublication('snapshot readback descriptor closure is uncertain', error, true);
                if (readFailure === undefined) throw uncertain;
              }
            }
            recordConversationSnapshotCommit(); created = false;
          }
          else if (!matches(temporary) || temporary!.mtimeNs !== owned.mtimeNs || temporary!.ctimeNs !== owned.ctimeNs
            || temporary!.mode !== owned.mode || temporary!.uid !== owned.uid || temporary!.gid !== owned.gid) {
            throw new Error('Snapshot commit has no exclusive owned witness');
          }
        } catch (witnessError) {
          throw fenceConversationPublication('snapshot rename outcome requires reconciliation', witnessError, false,
            { destination: filePath, temporary: tmpPath, dev: String(owned.dev), ino: String(owned.ino), size: String(owned.size) });
        }
      }
      // Best-effort cleanup so a failed write doesn't leave temp files behind.
      if (created && !closeUncertain) await removeOwnTemporaryFile(tmpPath, owned);
      // Authority callbacks can reject with an arbitrary primary Error. Preserve
      // that exact value; only storage failures receive the durable I/O type.
      if (authorityFailed && error === authorityFailure) throw error;
      return io(async () => { throw error; });
    } finally {
      noteFileChanged(filePath);
    }
  }), typeof content === 'string' ? () => Buffer.byteLength(content) : undefined);
}

/** The folder of a Persona inside its collection: neither of them may be a link. */
async function openShardToWrite({ file, within }: FileToSave): Promise<SafeFolder> {
  const folder = path.dirname(file);
  if (!within) return openFolderToWrite(folder);
  await fs.mkdir(folder, { recursive: true });
  const [collection, stats, canonicalCollection, canonical] = await Promise.all([
    fs.lstat(within), fs.lstat(folder, { bigint: true }), canonicalRealpath(within), canonicalRealpath(folder)]);
  if (!collection.isDirectory() || collection.isSymbolicLink()) throw new Error(`Persona collection path is not a link-free directory: ${within}`);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`Persona shard is not a link-free directory: ${folder}`);
  assertContainedPath(canonicalCollection, canonical);
  return { path: folder, stats, canonical };
}

interface WrittenFile extends FileToSave { tmpPath: string; folder: SafeFolder; owned?: BigIntStats; isPublished?: boolean }

async function writeBeside(written: WrittenFile): Promise<void> {
  const handle = await fs.open(written.tmpPath, 'wx', 0o600);
  try {
    await handle.writeFile(written.text);
    await aSave(() => handle.sync());
  } finally {
    written.owned = await handle.stat({ bigint: true }).finally(() => handle.close());
  }
}

/** Ends only once nothing is being written any more, also when one of them fails. */
async function writeAllBeside(files: readonly WrittenFile[]): Promise<void> {
  const failures: unknown[] = [];
  await inParallel(files, async one => {
    if (!failures.length) await writeBeside(one).catch(error => { failures.push(error); });
  }, FILES_AT_ONCE_WHEN_SOMEBODY_WAITS);
  if (failures.length) throw failures[0];
}

async function saveFilesOnce(files: readonly FileToSave[], begin: () => Promise<void>, onRemembered: () => void): Promise<void> {
  const assertCurrent = async () => {
    await assertWorkspaceMutationOwned();
    await assertBundledFlujoWorkloadEffectCurrent();
  };
  await assertCurrent();
  const folders = new Map(await Promise.all([...new Map(files.map(one => [path.dirname(one.file), one]))].map(async ([folder, one]) => {
    const memory = folderMemoryOf(one.file);
    const known = memory?.folder<SafeFolder>(folder);
    if (known) onRemembered();
    const opened = known ?? await openShardToWrite(one);
    memory?.rememberFolder(folder, opened);
    return [folder, opened] as const;
  })));
  const written = files.map((one): WrittenFile => ({ ...one, tmpPath: `${one.file}.tmp.${randomUUID()}`, folder: folders.get(path.dirname(one.file))! }));
  try {
    await writeAllBeside(written);
    const looked = new Set<SafeFolder>();
    let isBegun = false;
    for (const one of written) {
      let isAgain = false;
      await replaceFileWithRetry(one.tmpPath, one.file, { label: 'storage-replace', beforeAttempt: async () => {
        await assertUnchangedBeforeRename(one.tmpPath, one.owned, isAgain || !looked.has(one.folder) ? one.folder : undefined);
        if (!isBegun) await begin();
        if (!isBegun || isAgain) await assertLocksOf(files.map(({ file }) => file));
        isBegun = true;
        await assertCurrent();
        looked.add(one.folder);
        isAgain = true;
      } });
      one.isPublished = true;
    }
    await assertCurrent();
  } catch (error) {
    files.forEach(({ file }) => folderMemoryOf(file)?.forgetAll());
    await Promise.all(written.map(one => one.isPublished ? undefined : removeOwnTemporaryFile(one.tmpPath, one.owned)));
    throw error;
  } finally {
    files.forEach(({ file }) => noteFileChanged(file));
  }
  for (const one of written) {
    lockedFilesOf(one.file)?.saved(one.file, one.text);
    one.onSaved?.(markOf(one.owned!));
  }
  for (const { replaces } of files) if (replaces) await removeReplaced(replaces);
}

async function removeReplaced(file: string): Promise<void> {
  try {
    await assertBundledFlujoWorkloadEffectCurrent();
    await fs.unlink(file).finally(() => noteFileChanged(file));
  } catch (error) {
    if (!isNotThere(error)) throw error;
  }
}

/**
 * Saves several files in one go: all of them are on the disk beside their places before the first one gets its name, and
 * the right to write is asked for right then. A kill in between leaves the first ones, in the order given.
 */
async function saveFiles(files: readonly FileToSave[], before: readonly (() => Promise<void>)[] = []): Promise<void> {
  await Promise.all(files.map(({ file }) => assertCredentialStoreReady(file)));
  const save = () => withWorkspaceMutation(async () => {
    let isBegun = false;
    let isRemembered = false;
    const begin = async () => {
      isBegun = true;
      if (before.length) await assertLocksOf(files.map(({ file }) => file));
      for (const prepare of before) await prepare();
    };
    if (!files.length) return begin();
    try {
      await saveFilesOnce(files, begin, () => { isRemembered = true; });
    } catch (error) {
      const isAnotherFolder = isRemembered && !isBegun && (isNotThere(error) || error instanceof WrittenFileChangedError);
      if (!isAnotherFolder) throw error;
      await saveFilesOnce(files, begin, () => undefined);
    }
  });
  if (!files.length) return save();
  await savingInto(path.dirname(files[0].file), save, () => files.reduce((bytes, { text }) => bytes + Buffer.byteLength(text), 0));
}

async function savePiece({ files, parts }: Piece): Promise<void> {
  const before: (() => Promise<void>)[] = [];
  let save = () => saveFiles([...files.values()], before);
  for (const part of parts.values()) {
    const inner = save;
    save = () => part.save(prepare => { before.push(prepare); return inner(); });
  }
  await save();
}

/**
 * Everything `task` saves belongs together and is written in one go when it is through, in the order it was saved; until
 * then only `task` itself sees it. When `task` fails nothing was saved. It must not delete anything.
 */
export function saveTogether<T>(task: () => Promise<T>): Promise<T> {
  return pieceHere() ? task() : saveApart(task);
}

/** The same for what must be saved even when the work it belongs to fails. */
export async function saveApart<T>(task: () => Promise<T>): Promise<T> {
  const piece: Piece = { files: new Map(), parts: new Map() };
  try {
    const result = await withPiece(piece, task);
    await savePiece(piece);
    return result;
  } catch (error) {
    piece.parts.forEach(part => part.forget?.());
    throw error;
  }
}

/** Saves a file now, or with the rest of the piece of work it belongs to. */
async function saveFile(file: FileToSave): Promise<void> {
  const piece = pieceHere();
  if (!piece) return saveFiles([file]);
  piece.files.delete(file.file);
  piece.files.set(file.file, file);
}

function isJson(text: string | undefined): boolean {
  if (!text?.trim()) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** What is saved; where a file that is kept twice is gone, empty or damaged, what its copy says. */
async function readItemText(key: StorageKey, filePath: string): Promise<string | undefined> {
  const saved = await readStoredTextIfThere(filePath);
  if (!KEPT_TWICE.has(key) || isJson(saved)) return saved;
  const copy = await readStoredTextIfThere(copyOf(filePath));
  if (copy === undefined) return saved;
  if (isJson(copy)) log.warn(`${filePath} is missing or damaged; its copy counts until it is saved again or FLUJO restarts.`);
  return isJson(copy) || !saved?.trim() ? copy : saved;
}

/** Brings a file and its copy in line, whichever of the two is missing, damaged or older. */
export async function keepTwice(key: StorageKey): Promise<void> {
  const filePath = getFilePath(key);
  try {
    await assertCredentialStoreReady(filePath);
    await withWorkspaceMutation(() => oneAfterTheOther(writeChains, workspaceCacheKey('item', key), async () => {
      const text = await readItemText(key, filePath);
      if (text === undefined || !isJson(text)) return;
      for (const file of [filePath, copyOf(filePath)]) {
        if (await readStoredTextIfThere(file) !== text) await writeFileAtomic(file, text);
      }
    }));
  } catch (error) {
    log.warn(`Could not keep a second copy of ${filePath}. The next save or start tries again.`, error);
  }
}

export async function saveItem<T>(key: StorageKey, value: T, assertCurrent?: () => Promise<void>): Promise<void> {
  const filePath = getFilePath(key);
  if (key.startsWith('conversations/')) {
    const id = key.slice('conversations/'.length);
    assertSafeCollectionId(id);
    // An atomic snapshot replacement is idempotent, so a transient failure
    // (e.g. a Windows rename blocked by a scanner) is simply retried.
    await publishConversation(workspaceCacheKey('conversation-publication', id), value,
      owned => retryConversationPublication(() => withWorkspaceMutation(() => withConversationPublicationIntent(id,
        async () => { await writeFileAtomic(filePath, { conversation: true, value: owned }, assertCurrent); }))));
    tellStoredChange('conversations', id, value);
    return;
  }
  if (key.startsWith('conversation-messages/')) {
    await retryConversationPublication(() => writeFileAtomic(filePath, conversationJsonChunks([value], false), assertCurrent));
    return;
  }
  await itemTurn(key, save => save(value), assertCurrent);
}

type ItemTurn<R> = (save: (value: unknown) => Promise<void>) => Promise<R>;

/**
 * Reads, changes and saves one file as one turn: whoever changes the same file meanwhile, also in another FLUJO with the
 * same folder, waits, so nobody's change is lost. Inside, save only with `save`; `saveItem` for the same file would
 * wait for this turn and never come back.
 */
export function inItemTurn<R>(key: StorageKey, task: ItemTurn<R>, assertCurrent?: () => Promise<void>): Promise<R> {
  return itemTurn(key, save => inTurnOfEveryFlujo(key, () => task(save)), assertCurrent);
}

/** A disk without room for the mark of a turn, or another FLUJO that never gives its turn back, keeps nobody from saving. */
async function inTurnOfEveryFlujo<R>(key: StorageKey, task: () => Promise<R>): Promise<R> {
  const { withWorkspaceRuntimeLock } = await import('@/backend/services/enduringAgents/runtimeLock');
  let running: Promise<R> | undefined;
  await withWorkspaceRuntimeLock(`stored-${key}`, () => running = task()).catch(error => {
    if (!running) log.warn(`Could not wait for another FLUJO that may change "${key}"; going on without it.`, error);
  });
  return running ?? task();
}

async function itemTurn<R>(key: StorageKey, task: ItemTurn<R>, assertCurrent?: () => Promise<void>): Promise<R> {
  const filePath = getFilePath(key);
  await assertCredentialStoreReady(filePath);
  const save = async (value: unknown) => {
    const saved = key === StorageKey.SPEECH_SETTINGS ? settingsToSave(value) : value;
    await writeFileAtomic(filePath, JSON.stringify(saved, null, 2), assertCurrent);
    tellStoredChange(key, undefined, saved);
    log.verbose(`Successfully saved item to: ${filePath}`);
  };
  return withWorkspaceMutation(async () => {
    try {
      // Keyed per workspace (#406): the same StorageKey in two workspaces is two different files.
      const result = await oneAfterTheOther(writeChains, workspaceCacheKey('item', key), () => task(save));
      if (KEPT_TWICE.has(key)) await keepTwice(key);
      return result;
    } catch (error) {
      log.error(`Error saving item with key "${key}" to ${filePath}:`, error);
      throw error;
    }
  });
}

/** Authoritative ordinary-backup read: absent files are empty; interrupted or corrupt files fail. */
export async function loadItemForBackup<T>(key: StorageKey, defaultValue: T): Promise<T> {
  const filePath = getFilePath(key);
  await assertCredentialStoreReady(filePath);
  const content = await readItemText(key, filePath);
  if (content === undefined) return defaultValue;
  if (!content.trim()) throw new Error('Backup storage item is empty');
  return JSON.parse(content) as T;
}

/** A saved file that holds no valid JSON any more. Reading it again changes nothing. */
export class DamagedFileError extends Error {
  constructor(filePath: string, copy: string, cause: SyntaxError) {
    super(`Failed to parse JSON from ${filePath}. A backup has been created at ${copy}. Original error: ${cause.message}`, { cause });
    this.name = 'DamagedFileError';
  }
}

/** Reads what a file holds. A damaged file is copied before anybody writes it anew, once however often it is read. */
async function parseStored<T>(filePath: string, content: string): Promise<T> {
  try {
    return JSON.parse(content) as T;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    log.error(`CRITICAL: Failed to parse JSON from ${filePath}:`, error);
    const changedAt = (await statIfThere(filePath))?.mtimeMs ?? Date.now();
    const copy = `${filePath}.corrupted.${changedAt}.bak`;
    try {
      const isKept = (await statIfThere(copy))?.size === BigInt(Buffer.byteLength(content));
      if (!isKept) await fs.writeFile(copy, content);
    } catch (copyError) {
      log.error(`Failed to create backup of corrupted file:`, copyError);
    }
    throw new DamagedFileError(filePath, copy, error);
  }
}

export async function loadItem<T>(key: StorageKey, defaultValue: T): Promise<T> {
  // Returned conversation values become caller-owned once this read scope ends.
  if (key.startsWith('conversations/')) {
    return withConversationSnapshot<T, T>(key.slice('conversations/'.length), async state => state === undefined ? defaultValue : state);
  }
  // Outside tolerant recovery: a pending migration must never look like empty data.
  await assertCredentialStoreReady(getFilePath(key));
  try {
    const filePath = getFilePath(key);
    const content = await readItemText(key, filePath);
    if (content === undefined) {
      log.verbose(`Item with key "${key}" not found at ${filePath}, returning default.`);
      return defaultValue;
    }

    // An empty/whitespace-only file is almost always a botched/interrupted
    // write (the symptom the atomic write above prevents going forward), not
    // real corruption worth a hard error. Treat it as absent and return the
    // default so the caller can re-create it cleanly.
    if (content.trim().length === 0) {
      log.warn(`Item with key "${key}" at ${filePath} is empty; treating as missing and returning default.`);
      return defaultValue;
    }

    const parsedContent = await parseStored<T>(filePath, content);
    log.verbose(`Successfully loaded item from: ${filePath}`);
    return key === StorageKey.SPEECH_SETTINGS ? readSavedSettings(parsedContent) as T : parsedContent;
  } catch (error) {
    log.error(`CRITICAL: Error loading item with key "${key}" from ${getFilePath(key)}:`, error);
    throw error; // Re-throw the error instead of returning default
  }
}

async function statIfThere(filePath: string): Promise<BigIntStats | undefined> {
  try { return await lookAtNamedFile(filePath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Opt-in conversation hydration: reserve before materialization and retain through adoption.
 * The descriptor is closed before parsing/consumer work so recovery writes can rename on Windows.
 * A save that replaces the file meanwhile is read instead, with a reservation of its own.
 */
export async function withConversationSnapshot<T, R>(conversationId: string,
  consume: (state: T | undefined) => Promise<R>): Promise<R> {
  assertSafeCollectionId(conversationId);
  const key = `conversations/${conversationId}` as StorageKey;
  const filePath = getFilePath(key);
  await assertCredentialStoreReady(filePath);
  type Outcome = { value: R } | { replacedBy: BigIntStats | undefined };
  const readOf = (expected: BigIntStats) => withConversationLogReadAdmission(Number(expected.size), async (): Promise<Outcome> => {
    let content: string;
    try {
      content = (await readPlainFile(filePath, { expected })).toString('utf8');
    } catch (error) {
      if (!(error instanceof PlainFileReadError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const now = await statIfThere(filePath);
      if (now && sameFile(now, expected)) throw error;
      return { replacedBy: now };
    }
    if (!content.trim()) return { value: await consume(undefined) };
    return { value: await consume(await parseStored<T>(filePath, content)) };
  });
  for (let file = await statIfThere(filePath); file;) {
    const read = await readOf(file);
    if ('value' in read) return read.value;
    file = read.replacedBy;
  }
  await ensureStorageDir();
  return withConversationLogReadAdmission(0, () => consume(undefined));
}

export async function clearItem(key: StorageKey): Promise<void> {
  const filePath = getFilePath(key);
  await assertCredentialStoreReady(filePath);
  await withWorkspaceMutation(async () => {
    await assertCredentialStoreReady(filePath);
    try {
      if (KEPT_TWICE.has(key)) await fs.rm(copyOf(filePath), { force: true });
      await fs.unlink(filePath).finally(() => noteFileChanged(filePath));
      tellStoredChange(key);
      log.verbose(`Successfully cleared item: ${filePath}`); // Added verbose log
    } catch (error) {
      // Ignore if file doesn't exist (ENOENT)
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          log.warn(`Error clearing item with key "${key}" at ${filePath}:`, error);
      } else {
          log.verbose(`Item with key "${key}" not found at ${filePath}, nothing to clear.`); // Verbose for non-existent file
      }
    }
  });
}

// --- Per-item collections --------------------------------------------------
// Some stores (flows, and already conversations) are better kept as one file
// per item under db/<collection>/<id>.json than as one big array file: a write
// touches only the changed item (no whole-file rewrite / write amplification),
// and a single corrupt file can only take down that one item instead of the
// whole collection. These helpers mirror saveItem/loadItem/clearItem but operate
// on an individual item within a named collection directory, reusing the same
// atomic-write + per-key serialization machinery as the single-file API.

// Item ids become file names, and ids can originate from API callers (e.g. a
// flow POSTed to the public API), so they MUST be validated before being used
// to build a path — otherwise an id like `../../evil` would escape the
// collection directory (path traversal).
const SAFE_COLLECTION_ID = FILE_RECORD_ID_RULE.pattern;
export function assertSafeCollectionId(id: string): void {
  if (typeof id !== 'string' || !SAFE_COLLECTION_ID.test(id)) {
    throw new Error(`Unsafe collection item id: ${JSON.stringify(id)}`);
  }
}

const getCollectionDir = (collection: string) => path.join(storageDir(), collection);
const getCollectionItemPath = (collection: string, id: string) =>
  path.join(getCollectionDir(collection), `${id}.json`);

/** Lightweight freshness probe for a single collection item. */
export async function getCollectionItemStats(
  collection: string,
  id: string,
): Promise<{ mtimeMs: number; sizeBytes: number } | null> {
  assertSafeCollectionId(id);
  try {
    const stats = await fs.stat(getCollectionItemPath(collection, id));
    return { mtimeMs: stats.mtimeMs, sizeBytes: stats.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export const PERSONA_SHARDED_COLLECTIONS = [
  'persona-memories',
  'persona-mailbox',
  'persona-work-items',
  'persona-activities',
  'persona-lease-history',
] as const;
export type PersonaShardedCollection = typeof PERSONA_SHARDED_COLLECTIONS[number];
const PERSONA_SHARDED_COLLECTION_SET = new Set<string>(PERSONA_SHARDED_COLLECTIONS);

function assertPersonaShardedCollection(collection: string): asserts collection is PersonaShardedCollection {
  if (!PERSONA_SHARDED_COLLECTION_SET.has(collection)) {
    throw new Error(`Unsupported Persona-sharded collection: ${JSON.stringify(collection)}`);
  }
}

function assertContainedPath(parentPath: string, childPath: string): void {
  const relative = path.relative(path.resolve(parentPath), path.resolve(childPath));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Persona shard path escapes its collection: ${childPath}`);
  }
}

export function getLegacyCollectionItemPath(
  collection: PersonaShardedCollection,
  recordId: string,
): string {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(recordId);
  return getCollectionItemPath(collection, recordId);
}

export function getShardedCollectionItemPath(
  collection: PersonaShardedCollection,
  personaId: string,
  recordId: string,
): string {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(personaId);
  assertSafeCollectionId(recordId);
  const collectionDir = getCollectionDir(collection);
  const itemPath = path.join(collectionDir, personaId, `${recordId}.json`);
  assertContainedPath(collectionDir, itemPath);
  return itemPath;
}

async function lstatOrNull(filePath: string): Promise<import('fs').Stats | null> {
  try {
    return await fs.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

const shardChecks = new SharedFreshChecks<string | null>();

async function assertLinkFreeDirectory(
  collection: PersonaShardedCollection,
  personaId: string,
  create: boolean,
): Promise<string | null> {
  return shardChecks.run(JSON.stringify([getCollectionDir(collection), personaId, create]), () => checkShard(collection, personaId, create));
}

async function checkShard(
  collection: PersonaShardedCollection,
  personaId: string,
  create: boolean,
): Promise<string | null> {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(personaId);
  const collectionDir = getCollectionDir(collection);
  const shardDir = path.join(collectionDir, personaId);
  assertContainedPath(collectionDir, shardDir);

  if (create) await fs.mkdir(collectionDir, { recursive: true });
  const collectionStats = await lstatOrNull(collectionDir);
  if (!collectionStats) return null;
  if (!collectionStats.isDirectory() || collectionStats.isSymbolicLink()) {
    throw new Error(`Persona collection path is not a link-free directory: ${collectionDir}`);
  }

  if (create) {
    try {
      await fs.mkdir(shardDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const shardStats = await lstatOrNull(shardDir);
  if (!shardStats) return null;
  if (!shardStats.isDirectory() || shardStats.isSymbolicLink()) {
    throw new Error(`Persona shard is not a link-free directory: ${shardDir}`);
  }

  const [canonicalCollection, canonicalShard] = await Promise.all([
    canonicalRealpath(collectionDir),
    canonicalRealpath(shardDir),
  ]);
  assertContainedPath(canonicalCollection, canonicalShard);
  return shardDir;
}

async function readTextWithStatsOrNull(filePath: string): Promise<PersonaRecordText | null> {
  return readPersonaRecordText(filePath, storageDir());
}

async function readTextOrNull(filePath: string): Promise<string | null> {
  return (await readTextWithStatsOrNull(filePath))?.content ?? null;
}

/** The record where it lay before each Persona had a folder. Nobody changes it there without the lock of its Persona either. */
function readFlatRecord(collection: PersonaShardedCollection, personaId: string, recordId: string): Promise<string | null> {
  const flat = getLegacyCollectionItemPath(collection, recordId);
  const read = async () => await lstatOrNull(flat) && readTextOrNull(flat);
  const known = lockedFilesOf(getShardedCollectionItemPath(collection, personaId, recordId));
  return known ? known.read(flat, read) : read();
}

/** The record in the folder of its Persona, or else where it lay before. */
function readShardedRecord(collection: PersonaShardedCollection, personaId: string, recordId: string): Promise<string | null> {
  const shardedPath = getShardedCollectionItemPath(collection, personaId, recordId);
  return readUnderLock(shardedPath, async () => {
    const [sharded, flat] = await Promise.all([
      readTextOrNull(shardedPath),
      readFlatRecord(collection, personaId, recordId),
    ]);
    if (sharded !== null && flat !== null && sharded !== flat) throw new PersonaShardCollisionError(collection, personaId, recordId);
    return sharded ?? flat;
  });
}

export function parsePersonaShardRecord<T>(
  content: string,
  collection: PersonaShardedCollection,
  personaId: string,
  recordId: string,
): T {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    throw new Error(
      `Invalid JSON in Persona record ${JSON.stringify(`${collection}/${personaId}/${recordId}`)}: `
      + (error as Error).message,
    );
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Persona record ${JSON.stringify(recordId)} is not an object.`);
  }
  const candidate = value as { id?: unknown; personaId?: unknown };
  if (candidate.id !== recordId || candidate.personaId !== personaId) {
    throw new PersonaShardIdentityError(recordId, personaId);
  }
  return value as T;
}

export class PersonaShardCollisionError extends Error {
  readonly code = 'PERSONA_SHARD_COLLISION' as const;

  constructor(
    readonly collection: PersonaShardedCollection,
    readonly personaId: string,
    readonly recordId: string,
  ) {
    super(
      `Conflicting flat and sharded copies exist for `
      + `${JSON.stringify(`${collection}/${personaId}/${recordId}`)}.`,
    );
    this.name = 'PersonaShardCollisionError';
  }
}

export async function loadShardedCollectionItem<T>(
  collection: PersonaShardedCollection,
  personaId: string,
  recordId: string,
  defaultValue: T,
): Promise<T> {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(personaId);
  assertSafeCollectionId(recordId);
  const content = await readShardedRecord(collection, personaId, recordId);
  return content === null
    ? defaultValue
    : parsePersonaShardRecord<T>(content, collection, personaId, recordId);
}

export async function getShardedCollectionItemStats(
  collection: PersonaShardedCollection,
  personaId: string,
  recordId: string,
): Promise<{ mtimeMs: number; sizeBytes: number } | null> {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(personaId);
  assertSafeCollectionId(recordId);
  const shardDir = await assertLinkFreeDirectory(collection, personaId, false);
  const shardedPath = getShardedCollectionItemPath(collection, personaId, recordId);
  const legacyPath = getLegacyCollectionItemPath(collection, recordId);
  const [sharded, legacy] = await Promise.all([
    shardDir ? readTextWithStatsOrNull(shardedPath) : Promise.resolve(null),
    readTextWithStatsOrNull(legacyPath),
  ]);
  if (sharded && legacy && sharded.content !== legacy.content) {
    throw new PersonaShardCollisionError(collection, personaId, recordId);
  }
  const selected = sharded ?? legacy;
  if (!selected) return null;
  parsePersonaShardRecord(selected.content, collection, personaId, recordId);
  return {
    mtimeMs: selected.mtimeMs,
    sizeBytes: selected.sizeBytes,
  };
}

export async function saveShardedCollectionItem<T extends { id: string; personaId: string }>(
  collection: PersonaShardedCollection,
  personaId: string,
  recordId: string,
  value: T,
): Promise<void> {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(personaId);
  assertSafeCollectionId(recordId);
  if (value.id !== recordId || value.personaId !== personaId) {
    throw new Error('Persona-sharded save identity does not match its destination.');
  }
  const shardedPath = getShardedCollectionItemPath(collection, personaId, recordId);
  const legacyPath = getLegacyCollectionItemPath(collection, recordId);
  await runInWriteChain(`persona-shard/${collection}/${personaId}/${recordId}`, async () => {
    const legacy = await readFlatRecord(collection, personaId, recordId);
    const file: FileToSave = {
      file: shardedPath, within: getCollectionDir(collection), text: JSON.stringify(value, null, 2),
      onSaved: mark => tellStoredChange(collection, recordId, value, mark),
    };
    if (legacy !== null) {
      parsePersonaShardRecord(legacy, collection, personaId, recordId);
      file.replaces = legacyPath;
    }
    await saveFile(file);
  });
}

export async function deleteShardedCollectionItem(
  collection: PersonaShardedCollection,
  personaId: string,
  recordId: string,
): Promise<void> {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(personaId);
  assertSafeCollectionId(recordId);
  const shardedPath = getShardedCollectionItemPath(collection, personaId, recordId);
  const legacyPath = getLegacyCollectionItemPath(collection, recordId);
  await runInWriteChain(`persona-shard/${collection}/${personaId}/${recordId}`, async () => {
    const shardDir = await assertLinkFreeDirectory(collection, personaId, false);
    const contents = await Promise.all([
      shardDir ? readTextOrNull(shardedPath) : null,
      readFlatRecord(collection, personaId, recordId),
    ]);
    for (const content of contents) if (content !== null) parsePersonaShardRecord(content, collection, personaId, recordId);
    await Promise.all([shardedPath, legacyPath].map(async (filePath) => {
      try {
        await fs.unlink(filePath).finally(() => noteFileChanged(filePath));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }));
    tellStoredChange(collection, recordId);
  });
}

type OwnedRecord = { id: string; personaId: string };

/** The folders of the Personas, and the records from before each Persona had one. */
async function entriesOfShardedCollection(collection: PersonaShardedCollection): Promise<{ personaIds: string[]; flatIds: string[] }> {
  assertPersonaShardedCollection(collection);
  const collectionDir = getCollectionDir(collection);
  const stats = await lstatOrNull(collectionDir);
  if (!stats) return { personaIds: [], flatIds: [] };
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`Persona collection path is not a link-free directory: ${collectionDir}`);
  }
  const entries = (await fs.readdir(collectionDir, { withFileTypes: true }))
    .sort((left, right) => left.name.localeCompare(right.name));
  return {
    personaIds: entries.filter(entry => entry.isDirectory() && SAFE_COLLECTION_ID.test(entry.name)).map(entry => entry.name),
    flatIds: recordIdsAmong(entries.filter(entry => entry.isFile()).map(entry => entry.name)),
  };
}

/** FLUJO gives no other names, so a file with another one belongs to somebody else. */
function recordIdsAmong(names: string[]): string[] {
  return names.flatMap(name => name.endsWith('.json') && SAFE_COLLECTION_ID.test(name.slice(0, -'.json'.length))
    ? [name.slice(0, -'.json'.length)] : []).sort();
}

/** Reads records of one Persona by their ids. Nothing that was read counts before `verify` has settled. */
export async function openPersonaShard(collection: PersonaShardedCollection, personaId: string) {
  assertSafeCollectionId(personaId);
  const [{ flatIds }, folder] = await Promise.all([
    entriesOfShardedCollection(collection),
    openPersonaRecordFolder(path.join(getCollectionDir(collection), personaId), storageDir()),
  ]);
  const flat = new Set(flatIds);
  return {
    async read(recordId: string): Promise<unknown | null> {
      if (flat.has(recordId)) return loadShardedCollectionItem<unknown | null>(collection, personaId, recordId, null);
      assertSafeCollectionId(recordId);
      const text = await folder?.read(`${recordId}.json`);
      return text ? parsePersonaShardRecord<unknown>(text.content, collection, personaId, recordId) : null;
    },
    verify: async () => { await folder?.verify(); },
  };
}

async function readPersonaShardDirectory(collection: PersonaShardedCollection, personaId: string): Promise<OwnedRecord[]> {
  const shardDir = path.join(getCollectionDir(collection), personaId);
  const folder = await openPersonaRecordFolder(shardDir, storageDir());
  if (!folder) return [];
  const records: OwnedRecord[] = [];
  const deletedMeanwhile = (error: unknown) => { if (isNotThere(error)) return null; throw error; };
  const texts = readAhead(recordIdsAmong(await fs.readdir(shardDir)),
    async recordId => ({ recordId, text: await folder.read(`${recordId}.json`).catch(deletedMeanwhile) }));
  for await (const { recordId, text } of texts) {
    if (text) records.push(parsePersonaShardRecord<OwnedRecord>(text.content, collection, personaId, recordId));
  }
  await folder.verify();
  return records;
}

async function readFlatRecords(collection: PersonaShardedCollection, flatIds: string[]): Promise<OwnedRecord[]> {
  const records: OwnedRecord[] = [];
  for (const recordId of flatIds) {
    const content = await readStoredText(getLegacyCollectionItemPath(collection, recordId));
    let parsed: { personaId?: unknown };
    try {
      parsed = JSON.parse(content) as { personaId?: unknown };
    } catch (error) {
      throw new Error(
        `Invalid JSON in flat Persona record ${JSON.stringify(`${collection}/${recordId}`)}: `
        + (error as Error).message,
      );
    }
    if (typeof parsed.personaId !== 'string') {
      throw new Error(`Flat Persona record ${JSON.stringify(recordId)} has no owner.`);
    }
    assertSafeCollectionId(parsed.personaId);
    records.push(parsePersonaShardRecord<OwnedRecord>(content, collection, parsed.personaId, recordId));
  }
  return records;
}

function withoutCopies(collection: PersonaShardedCollection, records: OwnedRecord[]): OwnedRecord[] {
  const byId = new Map<string, OwnedRecord>();
  for (const record of records) {
    const existing = byId.get(record.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(record)) {
      throw new PersonaShardCollisionError(collection, record.personaId, record.id);
    }
    byId.set(record.id, record);
  }
  return [...byId.values()];
}

/** Every record of one Persona, straight from the files. */
export async function listShardedCollectionItems<T>(
  collection: PersonaShardedCollection,
  personaId: string,
): Promise<T[]> {
  assertSafeCollectionId(personaId);
  const { flatIds } = await entriesOfShardedCollection(collection);
  const [own, flat] = await Promise.all([
    readPersonaShardDirectory(collection, personaId),
    readFlatRecords(collection, flatIds),
  ]);
  return withoutCopies(collection, [...own, ...flat.filter(record => record.personaId === personaId)]) as T[];
}

export async function listAllShardedCollectionItems<T>(
  collection: PersonaShardedCollection,
): Promise<T[]> {
  const { personaIds, flatIds } = await entriesOfShardedCollection(collection);
  const records: OwnedRecord[] = [];
  for (const personaId of personaIds) records.push(...await readPersonaShardDirectory(collection, personaId));
  return withoutCopies(collection, [...records, ...await readFlatRecords(collection, flatIds)]) as T[];
}

/** The records from before each Persona had a folder of its own. */
export async function listFlatCollectionItems(collection: PersonaShardedCollection): Promise<OwnedRecord[]> {
  return readFlatRecords(collection, (await entriesOfShardedCollection(collection)).flatIds);
}

/** Whose record this is, told by where its file lies. */
export async function findPersonaOfItem(collection: PersonaShardedCollection, recordId: string): Promise<string | null> {
  assertSafeCollectionId(recordId);
  const { personaIds, flatIds } = await entriesOfShardedCollection(collection);
  const owners = await Promise.all(personaIds.map(async personaId => (
    await lstatOrNull(getShardedCollectionItemPath(collection, personaId, recordId)) ? [personaId] : []
  )));
  const flat = await readFlatRecords(collection, flatIds.filter(flatId => flatId === recordId));
  const [owner = null, other] = new Set([...owners.flat(), ...flat.map(({ personaId }) => personaId)]);
  if (other) throw new PersonaShardCollisionError(collection, other, recordId);
  return owner;
}

export async function migrateLegacyCollectionItem(
  collection: PersonaShardedCollection,
  personaId: string,
  recordId: string,
): Promise<'migrated' | 'already-migrated' | 'missing'> {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(personaId);
  assertSafeCollectionId(recordId);
  const shardedPath = getShardedCollectionItemPath(collection, personaId, recordId);
  const legacyPath = getLegacyCollectionItemPath(collection, recordId);
  return runInWriteChain(
    `persona-shard/${collection}/${personaId}/${recordId}`,
    async () => {
      const shardDir = await assertLinkFreeDirectory(collection, personaId, false);
      const [sharded, legacy] = await Promise.all([
        shardDir ? readTextOrNull(shardedPath) : null,
        readTextOrNull(legacyPath),
      ]);
      if (sharded !== null) parsePersonaShardRecord(sharded, collection, personaId, recordId);
      if (legacy !== null) parsePersonaShardRecord(legacy, collection, personaId, recordId);
      if (sharded !== null && legacy !== null && sharded !== legacy) {
        throw new PersonaShardCollisionError(collection, personaId, recordId);
      }
      if (legacy === null) return sharded === null ? 'missing' : 'already-migrated';
      if (sharded === null) {
        await assertLinkFreeDirectory(collection, personaId, true);
        await writeFileAtomic(shardedPath, legacy);
        if (await readTextOrNull(shardedPath) !== legacy) {
          throw new Error(`Could not verify migrated Persona record ${JSON.stringify(recordId)}.`);
        }
      }
      await assertBundledFlujoWorkloadEffectCurrent();
      await fs.unlink(legacyPath).finally(() => noteFileChanged(legacyPath));
      return 'migrated';
    },
  );
}

export async function deletePersonaCollectionShard(
  collection: PersonaShardedCollection,
  personaId: string,
): Promise<void> {
  assertPersonaShardedCollection(collection);
  assertSafeCollectionId(personaId);
  await runInWriteChain(`persona-shard/${collection}/${personaId}`, async () => {
    const shardDir = await assertLinkFreeDirectory(collection, personaId, false);
    if (!shardDir) return;
    const entries = await fs.readdir(shardDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new Error(
          `Persona shard contains a non-regular or linked entry: ${path.join(shardDir, entry.name)}`,
        );
      }
    }
    await fs.rm(shardDir, { recursive: true }).finally(() => noteFileChanged(shardDir));
    tellStoredChange(collection);
  });
}

// Run a task serialized behind any in-flight write for the same chain key, so
// concurrent saves/deletes of the SAME item can't interleave their
// temp-file/rename/unlink steps. Different keys still run concurrently.
//
// The caller's key is namespaced by the selected workspace (#406) so that ids
// that are only unique WITHIN a workspace (conversation ids, MCP server names,
// KV scopes) cannot serialize across workspaces — which would both be a
// needless bottleneck and, for read-modify-write callers, a correctness bug.
//
// NOT re-entrant: a task must never call runInWriteChain again with its own
// chain key. The nested call queues behind the task that is making it, and
// neither can ever complete. Code already running inside a chain must call the
// unchained form of whatever it needs.
export function runInWriteChain<T>(chainKey: string, task: () => Promise<T>): Promise<T> {
  return withWorkspaceMutation(() => oneAfterTheOther(writeChains, workspaceCacheKey('chain', chainKey), task));
}

export async function saveCollectionItem<T>(collection: string, id: string, value: T): Promise<void> {
  assertSafeCollectionId(id);
  const filePath = getCollectionItemPath(collection, id);
  if (collection === 'conversations') {
    await publishConversation(workspaceCacheKey('conversation-publication', id), value,
      owned => retryConversationPublication(() => withWorkspaceMutation(() => withConversationPublicationIntent(id,
        () => writeFileAtomic(filePath, { conversation: true, value: owned })))));
    tellStoredChange(collection, id, value);
    return;
  }
  try {
    await runInWriteChain(`${collection}/${id}`, () => saveFile({
      file: filePath, text: JSON.stringify(value, null, 2), onSaved: mark => tellStoredChange(collection, id, value, mark),
    }));
    log.verbose(`Successfully saved collection item: ${filePath}`);
  } catch (error) {
    log.error(`Error saving collection item "${collection}/${id}" to ${filePath}:`, error);
    throw error;
  }
}

export async function loadCollectionItem<T>(collection: string, id: string, defaultValue: T): Promise<T> {
  assertSafeCollectionId(id);
  // Other collections retain their existing read policy and parsing behavior.
  if (collection === 'conversations') {
    return withConversationSnapshot<T, T>(id, async state => state === undefined ? defaultValue : state);
  }
  const filePath = getCollectionItemPath(collection, id);
  try {
    const content = await readStoredText(filePath);

    // An empty/whitespace-only file is almost always a botched write, not real
    // corruption; treat as absent so the caller can re-create it cleanly.
    if (content.trim().length === 0) {
      log.warn(`Collection item "${collection}/${id}" at ${filePath} is empty; treating as missing.`);
      return defaultValue;
    }

    return await parseStored<T>(filePath, content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      log.verbose(`Collection item "${collection}/${id}" not found at ${filePath}, returning default.`);
      return defaultValue;
    }
    log.error(`CRITICAL: Error loading collection item "${collection}/${id}" from ${filePath}:`, error);
    throw error;
  }
}

export async function deleteCollectionItem(collection: string, id: string): Promise<void> {
  assertSafeCollectionId(id);
  const filePath = getCollectionItemPath(collection, id);
  // Delete through the same write chain so it can't race an in-flight save of
  // the same item.
  await runInWriteChain(`${collection}/${id}`, async () => {
    try {
      await assertBundledFlujoWorkloadEffectCurrent();
      await fs.unlink(filePath).finally(() => noteFileChanged(filePath));
      log.verbose(`Successfully deleted collection item: ${filePath}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      log.verbose(`Collection item "${collection}/${id}" not found at ${filePath}, nothing to delete.`);
    }
    tellStoredChange(collection, id);
  });
}

/** Removes a collection with everything in it. */
export async function deleteCollection(collection: string): Promise<void> {
  const ids = await listCollectionItemIds(collection);
  const folder = getCollectionDir(collection);
  await withWorkspaceMutation(() => fs.rm(folder, { recursive: true, force: true })).finally(() => noteFileChanged(folder));
  for (const id of ids) tellStoredChange(collection, id);
}

/** The ids of a collection in alphabetical order, without reading the items. `concerns` leaves out others. */
export async function listCollectionItemIds(collection: string, concerns: (id: string) => boolean = () => true): Promise<string[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(getCollectionDir(collection));
  } catch (error) {
    // A collection with no directory yet is simply empty.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  // Only real item files: skip temp writes, corruption backups and anything
  // that isn't a .json (the .tmp.* files end in a counter, not .json).
  const ids: string[] = [];
  await inShortTurns(entries, entry => {
    if (!entry.endsWith('.json') || entry.includes('.tmp.') || entry.includes('.corrupted.')) return;
    const id = entry.slice(0, -'.json'.length);
    if (concerns(id)) ids.push(id);
  });
  return ids.sort();
}

/** Each item with its id, or `error` when it cannot be read: one bad file never hides the others. */
export async function* readCollectionItems<T>(
  collection: string,
  ids?: readonly string[],
): AsyncGenerator<{ id: string; item?: T; error?: unknown }> {
  const dirPath = getCollectionDir(collection);
  yield* readAhead(ids ?? await listCollectionItemIds(collection), async (id) => {
    const filePath = path.join(dirPath, `${id}.json`);
    try {
      const content = await readStoredText(filePath);
      if (content.trim().length > 0) return { id, item: JSON.parse(content) as T };
      log.warn(`Collection item file ${filePath} is empty; skipping.`);
      return { id };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { id };
      log.error(`Failed to read collection item ${filePath}; skipping.`, error);
      return { id, error };
    }
  });
}

export async function listCollectionItems<T>(collection: string): Promise<T[]> {
  const items: T[] = [];
  for await (const { item } of readCollectionItems<T>(collection)) {
    if (item !== undefined) items.push(item);
  }
  return items;
}

/**
 * Fail-closed collection scan for records that participate in runtime
 * uniqueness, ordering, or fencing. Unlike the tolerant UI/listing helper, a
 * malformed, empty, unreadable, or filename-mismatched JSON item aborts the
 * whole authoritative read. `concerns` leaves out items by their id, unopened.
 */
export async function listCollectionItemEntriesStrict<T>(
  collection: string,
  concerns: (id: string) => boolean = () => true,
): Promise<Array<{ id: string; item: T }>> {
  const dirPath = getCollectionDir(collection);
  const ids = await listCollectionItemIds(collection, concerns);
  ids.forEach(assertSafeCollectionId);
  const items: Array<{ id: string; item: T }> = [];
  for await (const read of readAhead(ids, async (id) => {
    const content = await readStoredText(path.join(dirPath, `${id}.json`));
    if (content.trim().length === 0) {
      throw new Error(`Authoritative collection item ${JSON.stringify(`${collection}/${id}`)} is empty.`);
    }
    try {
      return { id, item: JSON.parse(content) as T };
    } catch (error) {
      throw new Error(
        `Authoritative collection item ${JSON.stringify(`${collection}/${id}`)} is invalid JSON: `
        + `${(error as Error).message}`,
      );
    }
  })) items.push(read);
  return items;
}

/**
 * Like listCollectionItems, but also returns the storage id, file size, and
 * last-modified time (mtimeMs, epoch ms). Used to backfill server-managed timestamps for legacy
 * items that predate them (e.g. flows without createdAt/updatedAt — #108),
 * mirroring how the conversations route derives times from file stats.
 */
export async function listCollectionItemsWithStats<T>(
  collection: string,
  onUnread?: (id: string, error: unknown) => void,
): Promise<Array<{ id: string; item: T; mtimeMs: number; sizeBytes: number }>> {
  const dirPath = getCollectionDir(collection);
  const results: Array<{ id: string; item: T; mtimeMs: number; sizeBytes: number }> = [];
  for await (const read of readAhead(await listCollectionItemIds(collection), async (id) => {
    const filePath = path.join(dirPath, `${id}.json`);
    try {
      const [content, stats] = await Promise.all([readStoredText(filePath), fs.stat(filePath)]);
      if (content.trim().length > 0) {
        return { id, item: JSON.parse(content) as T, mtimeMs: stats.mtimeMs, sizeBytes: stats.size };
      }
      log.warn(`Collection item file ${filePath} is empty; skipping.`);
    } catch (error) {
      log.error(`Failed to read collection item ${filePath}; skipping.`, error);
      onUnread?.(id, error);
    }
    return undefined;
  })) if (read) results.push(read);
  return results;
}

/**
 * One-time, idempotent migration from a single array file (db/<key>.json) to
 * per-item files (db/<collection>/<id>.json). Safe to call on every startup:
 *   - per-item files always WIN and are never overwritten (so a crash mid-run
 *     re-runs safely, and manual edits made after migration are preserved);
 *   - the legacy file is renamed to `<file>.migrated-<ts>.bak` (this IS the
 *     backup) only AFTER every item has been written;
 *   - items with an invalid/unsafe id are skipped with a loud error rather than
 *     silently re-keyed.
 * Returns the number of items found in the legacy file (0 when there was none).
 */
export async function migrateArrayFileToCollection<T>(
  key: StorageKey,
  collection: string,
  getId: (item: T) => string,
): Promise<number> {
  const legacyPath = getFilePath(key);
  let content: string;
  try {
    content = await readStoredText(legacyPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; // nothing to migrate
    throw error;
  }

  if (content.trim().length === 0) {
    // Empty legacy file: just archive it out of the way.
    await assertBundledFlujoWorkloadEffectCurrent();
    await fs.rename(legacyPath, `${legacyPath}.migrated-${Date.now()}.bak`);
    return 0;
  }

  let items: unknown;
  try {
    items = JSON.parse(content);
  } catch (error) {
    log.error(`Migration: legacy ${key}.json is not valid JSON; leaving it in place.`, error);
    return 0;
  }
  if (!Array.isArray(items)) {
    log.error(`Migration: legacy ${key}.json is not an array; leaving it in place.`);
    return 0;
  }

  await fs.mkdir(getCollectionDir(collection), { recursive: true });
  for (const item of items as T[]) {
    let id: string;
    try {
      id = getId(item);
      assertSafeCollectionId(id);
    } catch (error) {
      log.error(`Migration: skipping ${collection} item with invalid/unsafe id`, error);
      continue;
    }
    const itemPath = getCollectionItemPath(collection, id);
    // Per-item files win: never clobber one that already exists.
    try {
      await fs.access(itemPath);
      log.debug(`Migration: ${collection}/${id} already exists; keeping the existing file.`);
      continue;
    } catch {
      // Doesn't exist yet — write it below.
    }
    await writeFileAtomic(itemPath, JSON.stringify(item, null, 2));
  }

  // Archive the legacy file only after every item has been (re)written.
  await assertBundledFlujoWorkloadEffectCurrent();
  await fs.rename(legacyPath, `${legacyPath}.migrated-${Date.now()}.bak`);
  log.info(`Migration: moved ${items.length} ${collection} item(s) from ${key}.json to per-item storage.`);
  return items.length;
}
