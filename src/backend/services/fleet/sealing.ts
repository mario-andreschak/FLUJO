import fs from 'node:fs/promises';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import type { FleetSealSource, FleetSecretsView } from '@/shared/types/fleet';
import { DEFAULT_PASSWORD } from '@/utils/encryption/format';
import { readOperatorSecret } from '@/utils/encryption/operatorSecret';
import { getSystemKeyStatus, getSystemSecret, SystemKeyError, systemKeyWasSetUp } from '@/utils/encryption/systemKey';
import { createLogger } from '@/utils/logger';
import { FleetError, problemFrom } from './errors';
import type { Found } from './regularLook';
import { fleetDir, fleetFile, inFleetQueue, installState, readFleetFile } from './store';
import { writePrivateFile } from '@/utils/privateFile';

const log = createLogger('backend/services/fleet/sealing');

/**
 * Seals installation-wide fleet secrets (the machine key, invite codes, provider accounts, tunnel tokens and the
 * sealing secrets of the cloud machines this FLUJO made).
 *
 * Fleet uses the strongest protection this install has, in this order:
 * 1. the operator secret file (`FLUJO_ENCRYPTION_SECRET_FILE`), which containers and cloud machines get;
 * 2. `FLUJO_FLEET_SEAL_SECRET`, which Fleet itself gives the cloud machines it creates;
 * 3. this install's system key (Windows DPAPI, macOS Keychain, Linux Secret Service).
 * A value sealed with one of them starts with `fleet-seal:v1`.
 *
 * A computer without any of them (a Linux server or desktop without a Secret Service, WSL, a plain container), or
 * whose key store does not answer before this data folder has a system key, gets basic protection: a random fleet key
 * in `<data>/fleet/seal-key.json`, sealed with FLUJO's published compatibility password (`DEFAULT_PASSWORD`, see
 * utils/encryption/README.md). Values sealed with that fleet key start with `fleet-seal:key-file:v1`. Anyone who copies
 * the data folder can open them, a workspace password does not cover them, and the Fleet page says so. As soon as a
 * stronger protection is available, the fleet key is sealed with it instead: the fleet key itself stays the same, so
 * every value stays readable and nothing has to be sealed again. A copy of the data folder taken before that move still
 * opens them, because the fleet key is not replaced.
 *
 * Fleet waits, and never falls back to basic protection, when the protection it needs does not answer: a system key
 * this data folder set up (also when its record is damaged), an unreadable `FLUJO_ENCRYPTION_SECRET_FILE`, or the
 * protection the fleet key was moved to when FLUJO was started without it.
 */

const FORMAT = 'fleet-seal:v1';
const KEY_FILE_FORMAT = 'fleet-seal:key-file:v1';
const INFO = Buffer.from('flujo-fleet-seal:v1');
const KEY_FILE = 'seal-key.json';
const SOURCES: readonly FleetSealSource[] = ['operator-file', 'environment', 'system-key', 'basic'];
/** A move to a stronger protection that failed is tried again after this pause. */
const MOVE_RETRY_MS = 60_000;
/** Copies of the fleet key that a crash left while it was written: `seal-key.json.new.<id>` and unfinished writes. */
const LEFTOVER = /^seal-key\.json\.(?:new\.[0-9a-f-]{36}(?:\.tmp\.[0-9a-f-]{36})?|(?:bak\.)?tmp\.[0-9a-f-]{36})$/;
/** A leftover this old is no write in progress; leftovers are looked for at most this often. */
const LEFTOVER_AGE_MS = 10 * 60_000;

type StrongSource = Exclude<FleetSealSource, 'basic'>;
interface Protector { secret: string; source: StrongSource }

interface SealKeyFile {
  version: 1;
  /** What the fleet key is sealed with now. */
  protection: FleetSealSource;
  /** The fleet key, sealed (`fleet-seal:v1`) with that protection. */
  sealedKey: string;
  createdAt: string;
  protectedAt: string;
}

interface SealingState {
  /** The fleet key of this install, once opened. */
  key?: string;
  nextMoveAt: number;
  nextLeftoverCheckAt: number;
  /** A copy was too young to be removed: it may still be written. */
  copyLeft?: boolean;
}

const shared = (): SealingState => installState<SealingState>('sealing', () => ({ nextMoveAt: 0, nextLeftoverCheckAt: 0 }));

/** Fleet's keys are protected by something that does not answer just now. Nothing is lost; FLUJO tries again. */
export class FleetKeysWaitingError extends FleetError {}

const LABELS: Record<FleetSealSource, string> = {
  'operator-file': 'the private secret file FLUJO was started with',
  environment: 'the sealing secret this cloud machine was given',
  'system-key': 'the system key store',
  basic: 'basic protection',
};

function keyFrom(secret: string, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, INFO, 32));
}

function sealWith(secret: string, plain: string, format: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret, salt), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [format, salt.toString('base64url'), iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

function formatOf(sealed: string): string | null {
  const parts = sealed.split('.');
  return parts.length === 5 && (parts[0] === FORMAT || parts[0] === KEY_FILE_FORMAT) ? parts[0] : null;
}

/** The plain text, or `null` when `secret` is not the one that sealed it. */
function openWith(secret: string, sealed: string): string | null {
  const [, salt, iv, tag, body] = sealed.split('.').map((part, index) => index === 0 ? Buffer.alloc(0) : Buffer.from(part, 'base64url'));
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret, salt), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function keyStoreProblem(error: unknown): FleetKeysWaitingError {
  const answered = error instanceof SystemKeyError && error.problem !== 'unavailable';
  return new FleetKeysWaitingError({
    code: 'KEY_STORE_LOCKED',
    message: answered
      ? 'The keys of your machines are kept by the system key store, which cannot hand them over here.'
      : 'The keys of your machines are kept by the system key store, which did not answer just now.',
    detail: error instanceof Error ? error.message : String(error),
    action: 'Unlock the keyring of this computer, or unlock FLUJO with your recovery key (Settings, Password and keys). FLUJO tries again on its own and nothing is lost.',
    at: new Date().toISOString(),
  });
}

function missingSecretProblem(source: 'operator-file' | 'environment'): FleetKeysWaitingError {
  const at = new Date().toISOString();
  if (source === 'environment') {
    return new FleetKeysWaitingError({
      code: 'KEY_SECRET_MISSING',
      message: 'The keys of your machines are protected by the sealing secret this machine was given, and FLUJO was started without it.',
      action: 'Start FLUJO again with the same FLUJO_FLEET_SEAL_SECRET as before. Nothing is lost.',
      at,
    });
  }
  if (process.env.FLUJO_ENCRYPTION_SECRET_FILE === undefined) {
    return new FleetKeysWaitingError({
      code: 'KEY_SECRET_MISSING',
      message: 'The keys of your machines are protected by a private secret file, and FLUJO was started without it.',
      action: 'Start FLUJO again with FLUJO_ENCRYPTION_SECRET_FILE naming the same private file as before. Nothing is lost.',
      at,
    });
  }
  return new FleetKeysWaitingError({
    code: 'KEY_SECRET_MISSING',
    message: 'FLUJO cannot read the private secret file it was started with.',
    action: 'Make FLUJO_ENCRYPTION_SECRET_FILE name the same private file as before, outside the data folder and readable only by this user. FLUJO tries again on its own and nothing is lost.',
    at,
  });
}

function environmentSecret(): string | null {
  const value = process.env.FLUJO_FLEET_SEAL_SECRET?.trim();
  return value && value.length >= 32 ? value : null;
}

/** The strongest protection this install has now, or `null` when it has none and basic protection is used. */
async function strongProtector(): Promise<Protector | null> {
  const operator = await readOperatorSecret().catch(() => null);
  if (operator) return { secret: operator, source: 'operator-file' };
  const fromEnvironment = environmentSecret();
  if (fromEnvironment) return { secret: fromEnvironment, source: 'environment' };
  let system: string | null = null;
  try {
    system = await getSystemSecret({ create: true });
  } catch (error) {
    // Only a data folder that never had a system key may do without one: a damaged record still means a key existed.
    if (await systemKeyWasSetUp()) throw keyStoreProblem(error);
  }
  if (system) return { secret: system, source: 'system-key' };
  if (process.env.FLUJO_ENCRYPTION_SECRET_FILE !== undefined) throw missingSecretProblem('operator-file');
  return null;
}

/**
 * The secret of one particular protection. Throws when that protection does not answer or FLUJO was started without
 * it; `null` only for a system key this data folder never set up (it came from another computer).
 */
async function secretOf(source: FleetSealSource): Promise<string | null> {
  if (source === 'basic') return DEFAULT_PASSWORD;
  if (source === 'operator-file' || source === 'environment') {
    const secret = source === 'operator-file' ? await readOperatorSecret().catch(() => null) : environmentSecret();
    if (secret === null) throw missingSecretProblem(source);
    return secret;
  }
  try {
    return await getSystemSecret();
  } catch (error) {
    throw keyStoreProblem(error);
  }
}

/** What the fleet key file says protects the fleet key, or `null` when there is no fleet key file. */
async function keptProtection(): Promise<FleetSealSource | null> {
  return (await readFleetFile(KEY_FILE, parseKeyFile).catch(() => null))?.protection ?? null;
}

function parseKeyFile(value: unknown): SealKeyFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<SealKeyFile>;
  if (file.version !== 1 || !SOURCES.includes(file.protection as FleetSealSource) || typeof file.sealedKey !== 'string'
    || !file.sealedKey.startsWith(`${FORMAT}.`) || typeof file.createdAt !== 'string' || typeof file.protectedAt !== 'string') return null;
  return file as SealKeyFile;
}

const keyFileText = (file: SealKeyFile): string => `${JSON.stringify(file, null, 2)}\n`;

/** A new fleet key with basic protection. When another FLUJO process made one first, its key wins. */
async function createKeyFile(): Promise<SealKeyFile> {
  const now = new Date().toISOString();
  const created: SealKeyFile = {
    version: 1, protection: 'basic', sealedKey: sealWith(DEFAULT_PASSWORD, randomBytes(32).toString('base64url'), FORMAT), createdAt: now, protectedAt: now,
  };
  const file = fleetFile(KEY_FILE);
  const temporary = `${file}.new.${randomUUID()}`;
  await writePrivateFile(temporary, keyFileText(created), 'fleet-seal-key-new');
  try {
    await fs.link(temporary, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const existing = await readFleetFile(KEY_FILE, parseKeyFile);
      if (existing) return existing;
      throw FleetError.of('INTERNAL', 'Another FLUJO process is creating the key for your machines.', { action: 'Try again in a moment.' });
    }
    await writePrivateFile(file, keyFileText(created), 'fleet-seal-key');
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
  await writePrivateFile(`${file}.bak`, keyFileText(created), 'fleet-seal-key-bak');
  log.warn('This computer has no key store FLUJO can use, so Fleet keeps its keys with basic protection until one is available.');
  return created;
}

/** This install's fleet key; with `create`, a new one with basic protection when there is none yet. */
async function fleetKey(create: boolean): Promise<string | null> {
  const state = shared();
  if (state.key) return state.key;
  return inFleetQueue(KEY_FILE, async () => {
    if (state.key) return state.key;
    const file = (await readFleetFile(KEY_FILE, parseKeyFile)) ?? (create ? await createKeyFile() : null);
    if (!file) return null;
    const secret = await secretOf(file.protection);
    const key = secret === null ? null : openWith(secret, file.sealedKey);
    if (key === null) {
      throw FleetError.of('INTERNAL', `The key for your machines is locked with ${LABELS[file.protection]}, which cannot open it here.`, {
        action: 'Start FLUJO the way it was started when the first machine was connected, or connect your machines again. This happens when the data folder came from another computer.',
      });
    }
    state.key = key;
    return key;
  });
}

/** Removes copies of the fleet key that a crash left behind while it was written, so none outlives a move. */
async function removeLeftovers(state: SealingState): Promise<void> {
  const now = Date.now();
  if (now < state.nextLeftoverCheckAt) return;
  state.nextLeftoverCheckAt = now + LEFTOVER_AGE_MS;
  state.copyLeft = false;
  const names = await fs.readdir(fleetDir()).catch(() => [] as string[]);
  await Promise.all(names.filter(name => LEFTOVER.test(name)).map(async name => {
    const file = fleetFile(name);
    const info = await fs.lstat(file).catch(() => null);
    if (!info?.isFile()) return;
    if (now - info.mtimeMs < LEFTOVER_AGE_MS) {
      state.copyLeft = true;
      return;
    }
    await fs.unlink(file).then(() => log.info(`Removed ${name}, a copy of Fleet's key left by an interrupted write`), () => undefined);
  }));
}

/**
 * Seals the fleet key with the strongest protection available now, when it still has basic protection. The copy is
 * replaced first, so once the main file has moved no copy with basic protection is left behind; copies an interrupted
 * write left are removed. A move that fails is tried again a minute later; it throws only when the key file cannot be
 * read.
 */
export async function protectFleetKey(): Promise<FleetSealSource | null> {
  const state = shared();
  await removeLeftovers(state);
  const existing = await readFleetFile(KEY_FILE, parseKeyFile);
  if (!existing || existing.protection !== 'basic' || Date.now() < state.nextMoveAt) return existing?.protection ?? null;
  const strong = await strongProtector().catch(() => null);
  if (!strong) return 'basic';
  try {
    return await inFleetQueue(KEY_FILE, async () => {
      const current = await readFleetFile(KEY_FILE, parseKeyFile);
      if (!current || current.protection !== 'basic') return current?.protection ?? null;
      const key = openWith(DEFAULT_PASSWORD, current.sealedKey);
      if (key === null) throw new Error('The fleet key with basic protection did not open');
      const moved: SealKeyFile = { ...current, protection: strong.source, sealedKey: sealWith(strong.secret, key, FORMAT), protectedAt: new Date().toISOString() };
      if (openWith(strong.secret, moved.sealedKey) !== key) throw new Error('The moved fleet key did not open');
      const file = fleetFile(KEY_FILE);
      await writePrivateFile(`${file}.bak`, keyFileText(moved), 'fleet-seal-key-bak');
      await writePrivateFile(file, keyFileText(moved), 'fleet-seal-key');
      state.key = key;
      state.nextMoveAt = 0;
      log.info(`Fleet's keys are now protected by ${LABELS[strong.source]}`);
      return strong.source;
    });
  } catch (error) {
    state.nextMoveAt = Date.now() + MOVE_RETRY_MS;
    log.warn('Could not give Fleet\'s keys stronger protection yet; trying again in a minute', error);
    return 'basic';
  }
}

/** What there is left to do for the protection of the fleet key, after doing what can be done now. */
export async function lookAfterFleetKey(): Promise<Found> {
  const protection = await protectFleetKey();
  if (shared().copyLeft) return 'something';
  return protection === 'basic' ? 'some-day' : 'nothing';
}

/** Why Fleet's keys have basic protection: this computer has no key store FLUJO can use, or it did not answer. */
async function basicView(): Promise<FleetSecretsView> {
  const status = await getSystemKeyStatus().catch(() => null);
  return { protection: 'basic', keyStore: status?.available ? 'not-answering' : 'none' };
}

/** How Fleet's keys are protected now, for the Fleet page. Moves them to a stronger protection first when it can. */
export async function fleetSecretsView(): Promise<FleetSecretsView> {
  const kept = await protectFleetKey().catch((error) => {
    log.warn('Could not read Fleet\'s key file', error);
    return null;
  });
  try {
    if (kept && kept !== 'basic') await secretOf(kept);
    const strong = await strongProtector();
    if (kept === 'basic' || (!kept && !strong)) return await basicView();
    return { protection: kept ?? strong?.source ?? 'basic' };
  } catch (error) {
    const waitingFor: FleetSealSource = process.env.FLUJO_ENCRYPTION_SECRET_FILE !== undefined ? 'operator-file' : 'system-key';
    return { protection: kept ?? waitingFor, problem: problemFrom(error) };
  }
}

export async function sealFleetSecret(plain: string): Promise<string> {
  const strong = await strongProtector();
  if (strong) return sealWith(strong.secret, plain, FORMAT);
  const key = await fleetKey(true);
  if (key === null) throw FleetError.of('INTERNAL', 'This computer could not create the key for your machines.');
  return sealWith(key, plain, KEY_FILE_FORMAT);
}

/**
 * Opens a value sealed straight with a protection (`fleet-seal:v1`): with the strongest one this install has, else
 * with the one the fleet key was moved to. Waits (throws `FleetKeysWaitingError`) when that one is missing.
 */
async function openSealedDirectly(sealed: string): Promise<string | null> {
  const strong = await strongProtector();
  const plain = strong ? openWith(strong.secret, sealed) : null;
  if (plain !== null) return plain;
  const kept = await keptProtection();
  if (!kept || kept === 'basic' || kept === strong?.source) return null;
  const secret = await secretOf(kept);
  return secret === null ? null : openWith(secret, sealed);
}

export async function openFleetSecret(sealed: string): Promise<string> {
  const format = formatOf(sealed);
  if (!format) throw FleetError.of('INTERNAL', 'A saved secret of your machines has an unknown format.');
  let plain: string | null;
  if (format === KEY_FILE_FORMAT) {
    const key = await fleetKey(false);
    plain = key === null ? null : openWith(key, sealed);
  } else {
    plain = await openSealedDirectly(sealed);
  }
  if (plain !== null) return plain;
  throw FleetError.of('INTERNAL', 'A saved secret of your machines cannot be opened with this machine\'s key.', {
    action: 'Connect the account or machine again. This happens when the data folder was moved to another computer.',
  });
}
