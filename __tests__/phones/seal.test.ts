import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto';
import { areReaderKeys, newSenderKeys, proofOfSender, sealForReader } from '@/backend/services/phones/seal';

const from64 = (text: string) => Buffer.from(text, 'base64url');

it('seals exactly as the example of RFC 8291', () => {
  const own = createECDH('prime256v1');
  own.setPrivateKey(from64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
  const sealed = sealForReader('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, own, from64('DGv6ra1nlYgDCS1FRnbzlw'));
  expect(sealed.toString('base64url')).toBe('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

it('seals each message in another way, and the browser opens it', () => {
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const auth = Buffer.alloc(16, 7);
  const keys = { p256dh: browser.getPublicKey('base64url'), auth: auth.toString('base64url') };
  const sealed = [sealForReader('Grüße 你', keys), sealForReader('Grüße 你', keys)];
  expect(sealed[0].equals(sealed[1])).toBe(false);
  for (const message of sealed) {
    const [salt, sender, body] = [message.subarray(0, 16), message.subarray(21, 86), message.subarray(86)];
    const derive = (secret: Buffer, with_: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync('sha256', secret, with_, info, length));
    const shared = derive(browser.computeSecret(sender), auth, Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), sender]), 32);
    const open = createDecipheriv('aes-128-gcm', derive(shared, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), derive(shared, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    open.setAuthTag(body.subarray(-16));
    expect(Buffer.concat([open.update(body.subarray(0, -16)), open.final()]).toString()).toBe('Grüße 你\u0002');
  }
});

it('proves to the maker who sends, for half a day and only for that maker', () => {
  const keys = newSenderKeys();
  const [, token, key] = /^vapid t=(\S+), k=(\S+)$/.exec(proofOfSender('https://push.example.org/send/abc?x=1', keys, 'https://sender.example', 1_000_000))!;
  expect(key).toBe(keys.publicKey);
  const [head, claims, signature] = token.split('.');
  expect(JSON.parse(from64(head).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
  expect(JSON.parse(from64(claims).toString())).toEqual({ aud: 'https://push.example.org', exp: 1_000 + 12 * 60 * 60, sub: 'https://sender.example' });
  const point = from64(key);
  const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
  expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, from64(signature))).toBe(true);
});

it('takes only real keys of a browser', () => {
  const good = { p256dh: newSenderKeys().publicKey, auth: Buffer.alloc(16).toString('base64url') };
  expect(areReaderKeys(good)).toBe(true);
  for (const bad of [null, {}, { ...good, auth: 'short' }, { ...good, p256dh: 'BBBB' }, { ...good, p256dh: Buffer.alloc(65, 4).toString('base64url') }]) expect(areReaderKeys(bad)).toBe(false);
});
