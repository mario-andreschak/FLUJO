import fs from 'node:fs/promises';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import type { FleetSealSource, FleetSecretsView } from '@/shared/types/fleet';
import { DEFAULT_PASSWORD } from '@/utils/encryption/format';
import { readOperatorSecret } from '@/utils/encryption/operatorSecret';
import { getSystemKeyStatus, getSystemSecret } from '@/utils/encryption/systemKey';
import { createLogger } from '@/utils/logger';
import { FleetError, problemFrom } from './errors';
import { fleetFile, inFleetQueue, installState, readFleetFile, writePrivateFile } from './store';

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
 * A computer without any of them (a Linux server or desktop without a Secret Service, WSL, a plain container) gets
 * the basic protection FLUJO gives saved credentials there (`DEFAULT_PASSWORD`, see utils/encryption/README.md): a
 * random fleet key in `<data>/fleet/seal-key.json`, sealed with FLUJO's published compatibility password. Values sealed
 * with that fleet key start with `fleet-seal:key-file:v1`. Anyone who copies the data folder can open them, and the
 * Fleet page says so. As soon as a stronger protection is available, the fleet key is sealed with it instead: the
 * fleet key itself stays the same, so every value stays readable and nothing has to be sealed again.
 *
 * A key that this data folder already keeps in the system store is waited for while the store does not answer; it is
 * never replaced by basic protection. With `FLUJO_ENCRYPTION_SECRET_FILE` set, the operator manages keys, so an
 * unreadable secret file is reported instead of falling back to basic protection.
 */

const FORMAT = 'fleet-seal:v1';
const KEY_FILE_FORMAT = 'fleet-seal:key-file:v1';
const INFO = Buffer.from('flujo-fleet-seal:v1');
const KEY_FILE = 'seal-key.json';
const SOURCES: readonly FleetSealSource[] = ['operator-file', 'environment', 'system-key', 'basic'];
/** A move to a stronger protection that failed is tried again after this pause. */
const MOVE_RETRY_MS = 60_000;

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
}

const shared = (): SealingState => installState<SealingState>('sealing', () => ({ nextMoveAt: 0 }));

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
  return new FleetKeysWaitingError({
    code: 'INTERNAL',
    message: 'Fleet\'s keys are kept by the system key store, which did not answer just now.',
    detail: error instanceof Error ? error.message : String(error),
    action: 'FLUJO tries again on its own and nothing is lost. To go on now, unlock the system keyring, or unlock FLUJO with your recovery key (Settings → Encryption).',
    at: new Date().toISOString(),
  });
}

function operatorFileProblem(): FleetKeysWaitingError {
  return new FleetKeysWaitingError({
    code: 'INTERNAL',
    message: 'Fleet cannot read the private secret file FLUJO was started with.',
    action: 'Make FLUJO_ENCRYPTION_SECRET_FILE name a private file outside the data folder that only this user can read. FLUJO tries again on its own.',
    at: new Date().toISOString(),
  });
}

/** The strongest protection this install has now, or `null` when it has none and basic protection is used. */
async function strongProtector(): Promise<Protector | null> {
  const operator = await readOperatorSecret().catch(() => null);
  if (operator) return { secret: operator, source: 'operator-file' };
  const fromEnvironment = process.env.FLUJO_FLEET_SEAL_SECRET?.trim();
  if (fromEnvironment && fromEnvironment.length >= 32) return { secret: fromEnvironment, source: 'environment' };
  let system: string | null = null;
  try {
    system = await getSystemSecret({ create: true });
  } catch (error) {
    if ((await getSystemKeyStatus().catch(() => null))?.keptIn) throw keyStoreProblem(error);
  }
  if (system) return { secret: system, source: 'system-key' };
  if (process.env.FLUJO_ENCRYPTION_SECRET_FILE !== undefined) throw operatorFileProblem();
  return null;
}

/** The secret of one particular protection, or `null` when this install does not have it now. */
async function secretOf(source: FleetSealSource): Promise<string | null> {
  if (source === 'basic') return DEFAULT_PASSWORD;
  if (source === 'operator-file') return readOperatorSecret().catch(() => null);
  if (source === 'environment') {
    const value = process.env.FLUJO_FLEET_SEAL_SECRET?.trim();
    return value && value.length >= 32 ? value : null;
  }
  try {
    return await getSystemSecret();
  } catch (error) {
    throw keyStoreProblem(error);
  }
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
      throw FleetError.of('INTERNAL', 'Another FLUJO process is creating Fleet\'s key.', { action: 'Try again in a moment.' });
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
      throw FleetError.of('INTERNAL', `Fleet's key is locked with ${LABELS[file.protection]}, which cannot open it here.`, {
        action: 'Start FLUJO the way it was started when Fleet was set up, or link your machines again. This happens when the data folder came from another computer.',
      });
    }
    state.key = key;
    return key;
  });
}

/**
 * Seals the fleet key with the strongest protection available now, when it still has basic protection. The copy is
 * replaced first, so once the main file has moved no copy with basic protection is left behind. Never throws: a move
 * that fails is tried again a minute later.
 */
export async function protectFleetKey(): Promise<FleetSealSource | null> {
  let state: SealingState;
  let existing: SealKeyFile | null;
  try {
    state = shared();
    existing = await readFleetFile(KEY_FILE, parseKeyFile);
  } catch (error) {
    log.warn('Could not read Fleet\'s key file', error);
    return null;
  }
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

/** How Fleet's keys are protected now, for the Fleet page. Moves them to a stronger protection first when it can. */
export async function fleetSecretsView(): Promise<FleetSecretsView> {
  const kept = await protectFleetKey();
  try {
    const strong = await strongProtector();
    return { protection: kept === 'basic' || !strong ? 'basic' : strong.source };
  } catch (error) {
    const waitingFor: FleetSealSource = process.env.FLUJO_ENCRYPTION_SECRET_FILE !== undefined ? 'operator-file' : 'system-key';
    return { protection: kept ?? waitingFor, problem: problemFrom(error) };
  }
}

export async function sealFleetSecret(plain: string): Promise<string> {
  const strong = await strongProtector();
  if (strong) return sealWith(strong.secret, plain, FORMAT);
  const key = await fleetKey(true);
  if (key === null) throw FleetError.of('INTERNAL', 'This computer could not create Fleet\'s key.');
  return sealWith(key, plain, KEY_FILE_FORMAT);
}

export async function openFleetSecret(sealed: string): Promise<string> {
  const format = formatOf(sealed);
  if (!format) throw FleetError.of('INTERNAL', 'A saved fleet secret has an unknown format.');
  const secret = format === KEY_FILE_FORMAT ? await fleetKey(false) : (await strongProtector())?.secret ?? null;
  const plain = secret === null ? null : openWith(secret, sealed);
  if (plain !== null) return plain;
  throw FleetError.of('INTERNAL', 'A saved fleet secret cannot be opened with this machine\'s key.', {
    action: 'Link the account or machine again. This happens when the data folder was moved to another computer.',
  });
}
