import crypto from 'node:crypto';

type Done = (error: Error | null, key: Buffer) => void;

/**
 * Turning a password into a key is slow on purpose, and the tests of the encryption and of approvals ask for the same
 * key again and again: when it is wrapped, unwrapped and checked. Every key is still derived for real, but only once
 * per test file.
 */
export function deriveEachKeyOnce(): void {
  const keys = new Map<string, Promise<Buffer>>();
  const hex = (value: unknown) => (typeof value === 'string' ? Buffer.from(value) : Buffer.from(value as Uint8Array)).toString('hex');
  const once = (way: 'pbkdf2' | 'scrypt') => {
    const real = crypto[way] as (...input: unknown[]) => void;
    const shared = (password: unknown, salt: unknown, ...rest: unknown[]) => {
      const options = rest.slice(0, -1), done = rest.at(-1) as Done;
      const name = JSON.stringify([way, hex(password), hex(salt), options]);
      let key = keys.get(name);
      if (!key) {
        key = new Promise((resolve, reject) => {
          real(password, salt, ...options, (error: Error | null, derived: Buffer) => (error ? reject(error) : resolve(derived)));
        });
        keys.set(name, key);
      }
      key.then(derived => done(null, Buffer.from(derived)), error => done(error, undefined as never));
    };
    Object.assign(crypto, { [way]: shared });
    afterAll(() => { Object.assign(crypto, { [way]: real }); });
  };
  once('pbkdf2');
  once('scrypt');
}
