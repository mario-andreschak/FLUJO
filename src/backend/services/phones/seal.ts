import {
  createCipheriv, createECDH, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type ECDH,
} from 'node:crypto';

/** What a browser gives out so that only it can read what is sent to it. */
export interface ReaderKeys {
  p256dh: string;
  auth: string;
}

export interface SenderKeys {
  publicKey: string;
  privateKey: string;
}

const RECORD_SIZE = 4096;
const LAST_RECORD = Buffer.from([2]);
const PROOF_LASTS_S = 12 * 60 * 60;

const derive = (secret: Buffer, salt: Buffer, info: Buffer, length: number): Buffer => Buffer.from(hkdfSync('sha256', secret, salt, info, length));

function newPair(): ECDH {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  return pair;
}

/** Seals a message so that only the browser with these keys can open it (RFC 8291, in the form of RFC 8188). */
export function sealForReader(text: string, reader: ReaderKeys, own: ECDH = newPair(), salt: Buffer = randomBytes(16)): Buffer {
  const readerKey = Buffer.from(reader.p256dh, 'base64url');
  const ownKey = own.getPublicKey();
  const shared = derive(own.computeSecret(readerKey), Buffer.from(reader.auth, 'base64url'),
    Buffer.concat([Buffer.from('WebPush: info\0'), readerKey, ownKey]), 32);
  const key = derive(shared, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = derive(shared, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(RECORD_SIZE);
  head.writeUInt8(ownKey.length, 4);
  return Buffer.concat([salt, head, ownKey, cipher.update(text), cipher.update(LAST_RECORD), cipher.final(), cipher.getAuthTag()]);
}

/** Whether these are keys of a browser at all: a point on the curve and 16 bytes. */
export function areReaderKeys(value: unknown): value is ReaderKeys {
  const { p256dh, auth } = (value ?? {}) as Partial<ReaderKeys>;
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || Buffer.from(auth, 'base64url').length !== 16) return false;
  try {
    newPair().computeSecret(Buffer.from(p256dh, 'base64url'));
    return true;
  } catch {
    return false;
  }
}

export function newSenderKeys(): SenderKeys {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = createPublicKey(privateKey).export({ format: 'jwk' });
  return {
    publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url'),
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

/** Proves to the maker of the phone that the message comes from the FLUJO the phone asked for messages (RFC 8292). */
export function proofOfSender(endpoint: string, { publicKey, privateKey }: SenderKeys, contact: string, now = Date.now()): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + PROOF_LASTS_S, sub: contact };
  const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
  const signature = sign('sha256', Buffer.from(text), { key: createPrivateKey(privateKey), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${text}.${signature.toString('base64url')}, k=${publicKey}`;
}

export const digestOf = (text: string): string => createHash('sha256').update(text).digest('base64url');
