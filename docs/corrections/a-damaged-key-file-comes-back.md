# A damaged or missing key file comes back from FLUJO's own copy, and a new key is made only when no copy fits

One damaged file, `db/encryption_key.json`, locked every saved key and password for good, although FLUJO kept a sealed
copy that nothing but a test could open. A missing file was replaced by a new key without a word.

A copy counts only once it has opened something that is saved: the newest one can belong to an earlier key. A copy that
needs a password, or a system key that does not answer just now, is a reason to wait, never to make a new key and never
to take an older copy that opens without it: that would remove the password of the person.

Enforced by:
- `__tests__/encryption/keyFileCopies.test.ts`
- `repairKeyFile` in `src/utils/encryption/secure.ts`
