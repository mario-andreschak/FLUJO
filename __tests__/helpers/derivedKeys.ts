import crypto from 'node:crypto';

/**
 * Turning a password into a key is slow on purpose, and the tests of the encryption ask for the same key again and
 * again: when it is wrapped, unwrapped and checked. Every key is still derived for real, but only once per test file.
 */
export function deriveEachKeyOnce(): void {
  const real = crypto.pbkdf2;
  const keys = new Map<string, Promise<Buffer>>();
  const hex = (value: crypto.BinaryLike) => (typeof value === 'string' ? Buffer.from(value) : Buffer.from(value as Uint8Array)).toString('hex');
  crypto.pbkdf2 = ((password, salt, iterations, length, digest, done) => {
    const name = [hex(password), hex(salt), iterations, length, digest].join(':');
    let key = keys.get(name);
    if (!key) {
      key = new Promise((resolve, reject) => {
        real(password, salt, iterations, length, digest, (error, derived) => (error ? reject(error) : resolve(derived)));
      });
      keys.set(name, key);
    }
    key.then(derived => done(null, Buffer.from(derived)), error => done(error, undefined as never));
  }) as typeof crypto.pbkdf2;
  afterAll(() => { crypto.pbkdf2 = real; });
}
