import type { KeyObject } from 'node:crypto';
import { sign } from 'node:crypto';
import { fromBase64Url } from './encoding';

/**
 * The certificate of encrypted home-network calls (docs/features/fleet.md, "Home-network listener"). A machine makes
 * it from its own fleet key, so no authority, no other secret and no choice of the person is involved. The caller
 * already has the other machine's public key and trusts one issuer only: that key. The names and dates in it say
 * nothing; the key does.
 */

export interface MachineCertificate {
  /** PEM. */
  cert: string;
  /** PEM (PKCS#8) of the machine's private key; stays in memory. */
  key: string;
}

const ISSUER = 'FLUJO';
const HOLDER = 'FLUJO machine';

function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  const length = body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const sequence = (...parts: Uint8Array[]) => der(0x30, ...parts);
const hex = (text: string) => Buffer.from(text, 'hex');
const ED25519 = sequence(hex('06032b6570'));
const VERSION_3 = hex('a003020102');
const SERIAL = hex('020101');
const COMMON_NAME = hex('0603550403');
/** Basic constraints, critical: this certificate may issue others. */
const MAY_ISSUE = der(0xa3, sequence(sequence(hex('0603551d13'), hex('0101ff'), der(0x04, sequence(hex('0101ff'))))));
const ALWAYS = sequence(der(0x17, Buffer.from('700101000000Z')), der(0x18, Buffer.from('99991231235959Z')));

const named = (name: string) => sequence(der(0x31, sequence(COMMON_NAME, der(0x0c, Buffer.from(name)))));
const bits = (bytes: Uint8Array) => der(0x03, Buffer.from([0]), bytes);

function certificate(holder: string, publicKey: string, extensions: Uint8Array[], signed: (content: Buffer) => Uint8Array): string {
  const content = sequence(VERSION_3, SERIAL, ED25519, named(ISSUER), ALWAYS, named(holder), sequence(ED25519, bits(fromBase64Url(publicKey))), ...extensions);
  const lines = sequence(content, ED25519, bits(signed(content))).toString('base64').match(/.{1,64}/g) ?? [];
  return ['-----BEGIN CERTIFICATE-----', ...lines, '-----END CERTIFICATE-----', ''].join('\n');
}

export function machineCertificate(publicKey: string, privateKey: KeyObject): MachineCertificate {
  return {
    cert: certificate(HOLDER, publicKey, [], content => sign(null, content, privateKey)),
    key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

/**
 * The only issuer a caller trusts for the machine with `publicKey`. It is made here from the key alone: a trusted
 * issuer's own signature is never looked at, only its key, which has to have signed the certificate that arrives.
 */
export function machineIssuer(publicKey: string): string {
  return certificate(ISSUER, publicKey, [MAY_ISSUE], () => new Uint8Array(64));
}

/** How Node names a certificate that was not made with the expected key. */
const OTHER_KEY_CODES = new Set([
  'CERT_SIGNATURE_FAILURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
]);

/** Whether an encrypted call stopped before anything was sent, because whoever answered does not hold the machine's key. */
export function answeredWithOtherKey(error: unknown): boolean {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === 'string' && OTHER_KEY_CODES.has(code);
}
