import fs from 'node:fs/promises';
import os from 'node:os';
import { promisify } from 'node:util';
import { createPrivateKey, createPublicKey, generateKeyPair, randomUUID, sign, verify, type KeyObject } from 'node:crypto';
import packageJson from '../../../../package.json';
import { isMachineId } from '@/shared/fleetModels';
import { createLogger } from '@/utils/logger';
import { getInstallMode } from '@/utils/paths';
import {
  FLEET_PROTOCOL_VERSION, type FleetMachineCard, type FleetMachineKind, type SignedFleetMachineCard,
} from '@/shared/types/fleet';
import { byAddressKind, isLoopbackHost, isPrivateNetworkHost } from './addressKinds';
import { advertisedAddresses, advertisedPower, encryptedHomeAddresses } from './advertised';
import { FleetError, isFleetError } from './errors';
import { base32, canonicalJson, fromBase64Url, sha256 } from './encoding';
import { machineCertificate, type MachineCertificate } from './machineCertificate';
import { FleetKeysWaitingError, openFleetSecret, sealFleetSecret } from './sealing';
import { fleetFile, inFleetQueue, readFleetFile, writeFleetFile } from './store';
import { writePrivateFile } from '@/utils/privateFile';
import { FINGERPRINT_WORDS } from './words';

const log = createLogger('backend/services/fleet/identity');
const generate = promisify(generateKeyPair);

/**
 * This install's fleet identity: one Ed25519 key pair, created on first use and kept in `<data>/fleet/machine.json`
 * with the private key sealed (sealing.ts). `machineId` = `m_` + the first 26 characters of the lower-case base32
 * SHA-256 of the raw public key, so it never changes for an install and anyone can check it against the key.
 */

const MACHINE_FILE = 'machine.json';
const MAX_NAME = 64;
const KINDS: readonly FleetMachineKind[] = ['desktop', 'server', 'docker', 'modal', 'runpod', 'fly'];

interface MachineFile {
  version: 1;
  machineId: string;
  publicKey: string;
  /** PKCS#8 DER of the private key, sealed. */
  privateKey: string;
  name?: string;
  createdAt: string;
}

interface LoadedIdentity {
  file: string;
  machineId: string;
  publicKey: string;
  privateKey: KeyObject;
  name?: string;
  createdAt: string;
}

interface IdentityGlobals {
  loading: Map<string, Promise<LoadedIdentity>>;
  cards: Map<string, { inputs: string; signed: SignedFleetMachineCard }>;
  warned: Set<string>;
}

const globals = globalThis as typeof globalThis & { __flujoFleetIdentity?: IdentityGlobals };
const shared = (): IdentityGlobals => (globals.__flujoFleetIdentity ??= { loading: new Map(), cards: new Map(), warned: new Set() });

export function machineIdFor(publicKey: string): string {
  return `m_${base32(sha256(fromBase64Url(publicKey))).slice(0, 26)}`;
}

export { isMachineId };

function parseMachineFile(value: unknown): MachineFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<MachineFile>;
  if (file.version !== 1 || typeof file.publicKey !== 'string' || typeof file.privateKey !== 'string'
    || typeof file.createdAt !== 'string' || file.machineId !== machineIdFor(file.publicKey)) return null;
  if (file.name !== undefined && typeof file.name !== 'string') return null;
  return file as MachineFile;
}

export function publicKeyObject(publicKey: string): KeyObject {
  const raw = fromBase64Url(publicKey);
  if (raw.length !== 32) throw FleetError.of('SIGNATURE_REJECTED', 'The other machine sent a key that FLUJO does not use between machines.');
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
}

const validName = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed && trimmed.length <= MAX_NAME && !/[\u0000-\u001f]/.test(trimmed) ? trimmed : undefined;
};

/** The name the FLUJO that made this cloud machine gave it (`FLUJO_FLEET_NAME`), when it is a usable name. */
export function givenMachineName(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const raw = env.FLUJO_FLEET_NAME;
  const name = validName(raw);
  if (raw?.trim() && !name) warnOnce(`name:${raw}`, `FLUJO_FLEET_NAME has to be 1 to ${MAX_NAME} characters without line breaks; this machine keeps its own name.`);
  return name;
}

async function createMachineFile(file: string): Promise<MachineFile> {
  const { publicKey, privateKey } = await generate('ed25519');
  const raw = publicKey.export({ format: 'jwk' }).x;
  if (!raw) throw FleetError.of('INTERNAL', 'This computer could not create its key for other machines.');
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });
  const name = givenMachineName();
  const machine: MachineFile = {
    version: 1,
    machineId: machineIdFor(raw),
    publicKey: raw,
    privateKey: await sealFleetSecret(der.toString('base64')),
    ...(name ? { name } : {}),
    createdAt: new Date().toISOString(),
  };
  const text = `${JSON.stringify(machine, null, 2)}\n`;
  const temporary = `${file}.new.${randomUUID()}`;
  await writePrivateFile(temporary, text, 'fleet-machine-new');
  try {
    // A link never replaces an existing file: when another FLUJO process created the key first, its key wins.
    await fs.link(temporary, file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      await fs.unlink(temporary).catch(() => undefined);
      const existing = await readFleetFile(MACHINE_FILE, parseMachineFile);
      if (existing) return existing;
      throw FleetError.of('INTERNAL', 'Another FLUJO process is creating this machine\'s key for other machines.', {
        action: 'Try again in a moment.',
      });
    }
    await writePrivateFile(file, text, 'fleet-machine');
  }
  await fs.unlink(temporary).catch(() => undefined);
  await writePrivateFile(`${file}.bak`, text, 'fleet-machine-bak');
  log.info(`Created this machine's fleet identity ${machine.machineId}`);
  return machine;
}

async function openIdentity(file: string, machine: MachineFile): Promise<LoadedIdentity> {
  let der: string;
  try {
    der = await openFleetSecret(machine.privateKey);
  } catch (error) {
    if (error instanceof FleetKeysWaitingError) throw error;
    throw FleetError.of('INTERNAL', 'This machine\'s key for other machines cannot be opened here.', {
      detail: isFleetError(error) ? error.problem.message : String(error),
      action: `This happens when the data folder came from another computer. Move ${MACHINE_FILE} out of the fleet folder to give this FLUJO a new key, then connect your machines again.`,
    });
  }
  const privateKey = createPrivateKey({ key: Buffer.from(der, 'base64'), format: 'der', type: 'pkcs8' });
  return { file, machineId: machine.machineId, publicKey: machine.publicKey, privateKey, name: machine.name, createdAt: machine.createdAt };
}

async function loadIdentity(): Promise<LoadedIdentity> {
  const file = fleetFile(MACHINE_FILE);
  const loading = shared().loading;
  const existing = loading.get(file);
  if (existing) return existing;
  const promise = inFleetQueue(MACHINE_FILE, async () => {
    const machine = (await readFleetFile(MACHINE_FILE, parseMachineFile)) ?? await createMachineFile(file);
    return openIdentity(file, machine);
  });
  loading.set(file, promise);
  promise.catch(() => { if (loading.get(file) === promise) loading.delete(file); });
  return promise;
}

export async function thisMachineId(): Promise<string> {
  return (await loadIdentity()).machineId;
}

/** What this machine shows callers on the home network who call it encrypted. */
export async function thisMachineCertificate(): Promise<MachineCertificate> {
  const identity = await loadIdentity();
  return machineCertificate(identity.publicKey, identity.privateKey);
}

/** Signs `data` with this machine's key; base64url. */
export async function signAsThisMachine(data: string | Uint8Array): Promise<string> {
  const identity = await loadIdentity();
  return sign(null, typeof data === 'string' ? Buffer.from(data, 'utf8') : data, identity.privateKey).toString('base64url');
}

export function verifySignature(publicKey: string, data: string | Uint8Array, signature: string): boolean {
  try {
    const bytes = fromBase64Url(signature);
    if (bytes.length !== 64) return false;
    return verify(null, typeof data === 'string' ? Buffer.from(data, 'utf8') : data, publicKeyObject(publicKey), bytes);
  } catch {
    return false;
  }
}

/** A card is valid when its id belongs to its key and its own key signed it. */
export function isValidCard(card: unknown, signature: unknown): card is FleetMachineCard {
  if (!card || typeof card !== 'object' || typeof signature !== 'string') return false;
  const value = card as Partial<FleetMachineCard>;
  if (value.protocol !== FLEET_PROTOCOL_VERSION || typeof value.publicKey !== 'string' || typeof value.machineId !== 'string'
    || typeof value.name !== 'string' || typeof value.kind !== 'string' || !Array.isArray(value.addresses)
    || value.addresses.some(address => typeof address !== 'string') || typeof value.issuedAt !== 'string') return false;
  if (value.encryptedAddresses !== undefined
    && (!Array.isArray(value.encryptedAddresses) || value.encryptedAddresses.some(address => typeof address !== 'string'))) return false;
  try {
    if (machineIdFor(value.publicKey) !== value.machineId) return false;
  } catch {
    return false;
  }
  return verifySignature(value.publicKey, canonicalJson(value), signature);
}

function warnOnce(key: string, message: string): void {
  const warned = shared().warned;
  if (warned.has(key)) return;
  warned.add(key);
  log.warn(message);
}

export function thisMachineKind(env: NodeJS.ProcessEnv = process.env): FleetMachineKind {
  const configured = env.FLUJO_FLEET_KIND?.trim().toLowerCase();
  if (!configured) return 'desktop';
  if ((KINDS as readonly string[]).includes(configured)) return configured as FleetMachineKind;
  warnOnce(`kind:${configured}`, `FLUJO_FLEET_KIND="${configured}" is not one of ${KINDS.join(', ')}; this machine shows as desktop.`);
  return 'desktop';
}

/** An https origin, or an http origin on this computer or the home network; anything else is not a fleet address. */
export function fleetAddress(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.username || url.password) return null;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol === 'https:' || (url.protocol === 'http:' && (isLoopbackHost(host) || isPrivateNetworkHost(host)))) return url.origin;
    return null;
  } catch {
    return null;
  }
}

/** Where other machines reach this FLUJO: `FLUJO_FLEET_PUBLIC_URL` (comma separated), and on RunPod the pod's proxy address. */
export function thisMachineAddresses(env: NodeJS.ProcessEnv = process.env): string[] {
  const addresses: string[] = [];
  for (const entry of (env.FLUJO_FLEET_PUBLIC_URL ?? '').split(',').map(item => item.trim()).filter(Boolean)) {
    const address = fleetAddress(entry);
    if (address) addresses.push(address);
    else warnOnce(`address:${entry}`, `FLUJO_FLEET_PUBLIC_URL entry "${entry}" is not an https address (or http on this computer or the home network); it is not offered to other machines.`);
  }
  const pod = env.RUNPOD_POD_ID?.trim();
  if (pod) {
    if (/^[a-z0-9-]+$/i.test(pod)) addresses.push(`https://${pod.toLowerCase()}-4200.proxy.runpod.net`);
    else warnOnce(`pod:${pod}`, `RUNPOD_POD_ID="${pod}" is not a pod id; its proxy address is not offered.`);
  }
  return [...new Set(addresses)];
}

/** Without a name of its own a container has its number for a name, and gets another one with every update. */
function computerName(): string {
  const name = os.hostname();
  return getInstallMode() === 'container' && /^[0-9a-f]{12}$/.test(name) ? 'FLUJO in Docker' : name || 'FLUJO';
}

function cardFields(identity: LoadedIdentity): Omit<FleetMachineCard, 'issuedAt'> {
  const power = advertisedPower();
  return {
    protocol: FLEET_PROTOCOL_VERSION,
    machineId: identity.machineId,
    publicKey: identity.publicKey,
    name: identity.name?.trim() || givenMachineName() || computerName(),
    kind: thisMachineKind(),
    flujoVersion: packageJson.version,
    platform: `${process.platform}-${process.arch}`,
    addresses: byAddressKind([...new Set([...thisMachineAddresses(), ...advertisedAddresses()])]),
    encryptedAddresses: encryptedHomeAddresses(),
    ...(power ? { power } : {}),
  };
}

/** This machine's public card, signed by its own key. Issued again only when something on it changes. */
export async function getThisMachine(): Promise<SignedFleetMachineCard> {
  const identity = await loadIdentity();
  const fields = cardFields(identity);
  const inputs = canonicalJson(fields);
  const cards = shared().cards;
  const cached = cards.get(identity.file);
  if (cached && cached.inputs === inputs) return cached.signed;
  const card: FleetMachineCard = { ...fields, issuedAt: new Date().toISOString() };
  const signed: SignedFleetMachineCard = { card, signature: sign(null, Buffer.from(canonicalJson(card), 'utf8'), identity.privateKey).toString('base64url') };
  cards.set(identity.file, { inputs, signed });
  return signed;
}

export async function renameThisMachine(name: string): Promise<SignedFleetMachineCard> {
  const trimmed = validName(name);
  if (!trimmed) {
    throw FleetError.of('INVALID_REQUEST', `A machine name has 1 to ${MAX_NAME} characters.`);
  }
  const file = fleetFile(MACHINE_FILE);
  await loadIdentity();
  await inFleetQueue(MACHINE_FILE, async () => {
    const machine = await readFleetFile(MACHINE_FILE, parseMachineFile);
    if (!machine) throw FleetError.of('INTERNAL', 'The file with this machine\'s name and key is missing.');
    await writeFleetFile(MACHINE_FILE, { ...machine, name: trimmed });
  });
  const loading = shared().loading;
  const current = await loading.get(file);
  if (current) loading.set(file, Promise.resolve({ ...current, name: trimmed }));
  return getThisMachine();
}

/** What this machine is called where somebody else reads it. */
export const nameOfThisMachine = async (): Promise<string> =>
  (await getThisMachine().then(({ card }) => card.name).catch(() => '')) || 'this FLUJO';

/** Four words from the SHA-256 of the two public keys (sorted), or of one key for an invite. Both sides show the same. */
export function fingerprint(publicKey: string, otherPublicKey?: string): string {
  const keys = [publicKey, ...(otherPublicKey ? [otherPublicKey] : [])].sort();
  const digest = sha256(Buffer.concat(keys.map(key => fromBase64Url(key))));
  return [0, 1, 2, 3].map(index => FINGERPRINT_WORDS[digest[index]]).join(' ');
}

/** Drops the identity kept in memory (tests switch data folders). */
export function forgetLoadedIdentity(): void {
  shared().loading.clear();
  shared().cards.clear();
}
