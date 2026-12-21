import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { getSystemSecret } from '@/utils/encryption/systemKey';
import { readOperatorSecret } from '@/utils/encryption/operatorSecret';
import { FleetError } from './errors';

/**
 * Seals installation-wide fleet secrets (the machine key, provider accounts, copied logins).
 *
 * The sealing key comes from, in this order:
 * 1. the operator secret file (`FLUJO_ENCRYPTION_SECRET_FILE`), which containers and cloud machines get;
 * 2. `FLUJO_FLEET_SEAL_SECRET`, which Fleet itself gives the cloud machines it creates;
 * 3. this install's system key (Windows DPAPI, macOS Keychain, Linux Secret Service).
 * Without any of them fleet secrets cannot be kept, and the error says how to provide one.
 */

const FORMAT = 'fleet-seal:v1';
const INFO = Buffer.from('flujo-fleet-seal:v1');

export type FleetSealSource = 'system-key' | 'operator-file' | 'environment';

async function sealingSecret(): Promise<{ secret: string; source: FleetSealSource }> {
  const operator = await readOperatorSecret().catch(() => null);
  if (operator) return { secret: operator, source: 'operator-file' };
  const fromEnvironment = process.env.FLUJO_FLEET_SEAL_SECRET?.trim();
  if (fromEnvironment && fromEnvironment.length >= 32) return { secret: fromEnvironment, source: 'environment' };
  const system = await getSystemSecret({ create: true }).catch(() => null);
  if (system) return { secret: system, source: 'system-key' };
  throw FleetError.of('INTERNAL', 'Fleet cannot keep secrets on this machine yet.', {
    action: 'Set up the system key (Settings → Encryption), or start FLUJO with FLUJO_ENCRYPTION_SECRET_FILE pointing to a private secret file.',
  });
}

function keyFrom(secret: string, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, INFO, 32));
}

export async function fleetSealSource(): Promise<FleetSealSource> {
  return (await sealingSecret()).source;
}

export async function sealFleetSecret(plain: string): Promise<string> {
  const { secret } = await sealingSecret();
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret, salt), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [FORMAT, salt.toString('base64url'), iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

export async function openFleetSecret(sealed: string): Promise<string> {
  const parts = sealed.split('.');
  if (parts.length !== 5 || parts[0] !== FORMAT) throw FleetError.of('INTERNAL', 'A saved fleet secret has an unknown format.');
  const { secret } = await sealingSecret();
  const [, salt, iv, tag, body] = parts.map((part, index) => index === 0 ? Buffer.alloc(0) : Buffer.from(part, 'base64url'));
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret, salt), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    throw FleetError.of('INTERNAL', 'A saved fleet secret cannot be opened with this machine\'s key.', {
      action: 'Link the account or machine again. This happens when the data folder was moved to another computer.',
    });
  }
}
