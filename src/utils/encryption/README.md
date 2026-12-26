# Workspace secret encryption

FLUJO stores provider keys, registry tokens and secret environment variables in the selected workspace. Password encryption protects stored secrets while the workspace is locked. It is not HTTP authentication: once unlocked, authorized local backend operations can use the keys until the process stops or the workspace is explicitly locked.

## Current format (version 2)

New data-encryption keys contain 32 cryptographically random bytes from Node's `crypto.randomBytes`. Secrets use AES-256-GCM with a fresh 12-byte nonce and a 16-byte authentication tag. The stored payload is `v2:nonceHex:tagHex:ciphertextBase64`, normally inside the existing `encrypted:` application envelope. A changed nonce, tag, ciphertext or format is rejected.

The password wraps a versioned keyring using AES-256-GCM. PBKDF2-HMAC-SHA256 derives a 32-byte wrapping key using a fresh 16-byte salt and 600,000 iterations. Authenticated associated data binds the envelope to its purpose, format version, encryption mode and key identity. Metadata is atomically replaced only after the wrapped keyring is complete; concurrent initialization and metadata changes are serialized per workspace.

**Default mode is storage obfuscation, not protection from someone who can read the workspace files.** It intentionally uses a published compatibility password so FLUJO works without asking for a password. Set a strong user password for meaningful protection of secrets at rest. Neither mode protects secrets from code already running as the same OS user while the workspace is unlocked.

## System key (#1443)

Where the computer offers a protected store, the keyring is wrapped by a system key instead of the public password: metadata `encryption_type: 'user'`, `key_protection: 'os-store'`. The system key is 32 random bytes kept by the operating system for this user account: Windows data protection (DPAPI, through the built-in Windows PowerShell), the macOS Keychain (`/usr/bin/security`) or the Linux Secret Service (`secret-tool`). No extra package or native build is involved. `<data>/keys/system-key.json` records where the key is kept and, on Windows, holds the copy that only this Windows user can open. One system key serves every workspace of a data folder. `FLUJO_SYSTEM_KEY_STORE=off` turns it off; worker hosts and installations with `FLUJO_ENCRYPTION_SECRET_FILE` never use it.

- **Fresh install**: the first key is wrapped by the system key. Without a store, or when it does not answer, the default protection is used as before.
- **Existing default-protected workspaces** move automatically on first use (status check, start, or first secret read). The data key stays the same, so every stored secret, task payload and worker snapshot stays readable. A copy of the old key file, sealed with the system key, is kept in `<data>/keys/before-system-key/`; the new key file is opened in memory before it replaces the old one in one atomic step. A crash before that step leaves the old file in place and the move runs again. A copy of the data folder taken before the move still carries the publicly wrapped key; to retire it, use credential migration with "Replace the active data key".
- **Store problems**: a store that does not answer is tried again after a growing pause (2 s up to one minute; startup retries up to every 5 minutes and then starts the deferred services). Meanwhile the workspace is locked with a plain explanation. A key is never replaced once its record exists: a lost or unreadable key (password reset, data folder from another computer) asks for the recovery key.
- **Recovery key**: the system key itself, shown in Settings → Encryption on the computer FLUJO runs on, to an admin when people sign in, and only while unlocked. Typed into the unlock dialog it opens the workspace and goes back into the store. A workspace restored from another FLUJO is re-protected with this computer's system key after its recovery key opens it once.
- Setting a password on top goes through credential migration (it can replace the data key). Worker snapshots carry the keyring like password-protected workspaces do.

## Copies of the key file

FLUJO keeps a copy of each workspace's key file in `<data>/keys/key-files/` (`keyFileCopies.ts`): one for each key, always as the file is now, so a new password or a move to the system key replaces the copy as well. A copy is the file itself, as locked as the original: with the system key, the password of the person or the operator's secret. It is made whenever a key has been opened or saved, so an existing workspace has one after its next start. When a workspace gets another key, the copy of the earlier key stays until the new key has opened something that is saved; the sealed copies in `before-system-key` go at the same moment, because an own copy is as good and never weaker than the file. Workers keep none.

When `db/encryption_key.json` is missing although something is saved, or is damaged (empty, cut off, no key file), `readMetadata` in `secure.ts` puts it back:

- The newest copy that opens a saved value counts. A copy of another key is passed over. The sealed copies in `before-system-key` are tried last. A copy that did not fit is tried again after a pause a hundred times as long as the try took, or at once before a new key is made.
- A copy that needs the password of the person is put in place when that password is typed; until then the workspace is locked as usual, and no older copy with another protection takes its place. A system store that does not answer is waited for. No new key is made meanwhile.
- The damaged file stays beside it as `encryption_key.json.corrupted.<time>.bak`. A file that can be read is never replaced, nor is one of a newer FLUJO.
- "What happened" on the page Machines says it once.
- When nothing fits, the next saved secret gets a new key. "Password and keys" in the settings says what has to be typed again (`lostKeys` in the status) until every saved key opens.

## Legacy data and upgrades

Version 1 used an eight-random-byte key represented as hexadecimal text and unauthenticated AES-CBC. It remains readable for compatibility, with exactly its original effective key representation. Legacy ciphertext cannot gain authentication retroactively.

On first access in default mode, or successful password authentication in user mode, FLUJO atomically replaces v1 metadata with an authenticated v2 keyring containing a new 32-byte active key and the old effective key for reads. Existing secret files are not bulk rewritten. Newly entered or replaced secret values use v2; old CBC values remain readable. Saving a record with an unchanged masked credential may retain its existing ciphertext. User-mode sessions left over from an older running build must authenticate again before writing secrets.

Password changes and default-to-user transitions rewrap the complete keyring without changing its existing keys. Mixed legacy/new values remain readable after restart and with a matching backup. Restore complete workspace backups including `db/encryption_key.json`; restoring old metadata without the corresponding secret files can lose access to values written after that backup. Take a backup before upgrading. Old FLUJO builds cannot read v2 metadata or ciphertext, so downgrading requires restoring a complete pre-upgrade backup.

Historical `encrypted_failed:` values contain plaintext. They are not produced by any encryption helper. Existing values retain read compatibility until explicitly replaced; upgrading the keyring does not encrypt these existing plaintext records. Explicitly re-save an affected model to encrypt its existing credential; sign in again to replace an affected registry account; re-enter and save each affected secret environment variable. An unchanged `********` environment-variable placeholder preserves the old value, so clicking Save without entering the secret does not repair that record. Failed encryption aborts the entire save and retains the old stored record, including all prior values in a batch environment-variable update. It never persists the submitted plaintext as a fallback.

## Runtime/session behavior

Session and server unlock state are workspace-scoped and contain a serialized v2 keyring (or a legacy effective key during compatibility reads). Session tokens expire after two hours from creation. The separate server unlock state has no timer, allowing background execution to continue after the UI session expires. Invalidating a UI token does not lock the server. Tokens and plaintext keys are not written to logs.

Worker snapshots carry the complete unlocked keyring inside their private bootstrap secret file, so old/new ciphertext remains readable in the restored workspace. Such snapshots contain credentials and must be handled as secrets.

Upgrade worker hosts before transferring a migrated workspace. Older worker builds cannot interpret a v2 keyring. On a worker an empty or malformed metadata file is an error, not an empty workspace: restore it from a matching backup instead of deleting it or generating a replacement key.

## Code and verification

- `format.ts`: authenticated envelopes, password key derivation, strict format validation and v1 read compatibility.
- `secure.ts`: workspace metadata lifecycle, atomic upgrade, password transitions and encryption/decryption API.
- `session.ts`: workspace-scoped sessions and server unlock state.
- `lockGate.ts`: HTTP 423 while a password-protected workspace is locked.
- `systemKeyStore.ts` / `systemKey.ts`: the operating system stores, the per-data-folder record, retries and the recovery key.
- `__tests__/encryption/systemKey.test.ts`: fresh install, automatic move, crash between backup and move, store down and back, lost key and recovery, restored workspaces, snapshot capture and the recovery-key route. `__tests__/encryption/secretServiceStore.test.ts`: a locked Linux keyring is reported as locked, never as a lost key.
- `keyFileCopies.ts`, `storedCiphertext.ts`: the copies of the key file, and whether a key belongs to what is saved. `__tests__/encryption/keyFileCopies.test.ts`: every kind of damage with each protection, copies of other keys, a stop in the middle, and what is said when nothing fits.
- `__tests__/encryption/systemKeyRealStore.test.ts`: the same journeys against the real store of the computer: store and read back, restart, data-key replacement, automatic move, lost-key recovery and restored workspaces; on Linux also a locked keyring, a session without a keyring service and no session at all. `npm run check:system-key-store` (`scripts/check-system-key-store.mjs`) runs it, on Linux inside a throwaway GNOME keyring under its own D-Bus session; CI runs it on macOS, Windows and Linux in `verify-full.yml`. Ordinary test runs never touch a real store.
- `__tests__/encryption/dekInvariant.test.ts`: real temp-directory crypto tests for legacy/new reads, upgrade interruption, backup/restore, restart, password changes, tamper rejection and concurrent initialization.
- `__tests__/encryption/credentialFailure.test.ts`: failure-path tests ensuring model and registry saves preserve previous credentials.
- `__tests__/encryption/envCredentialFailure.test.ts`: single and batch environment-variable writes preserve all old values when encryption or initialization fails.

Decryption returns `null` for invalid ciphertext or credentials; a locked workspace throws `EncryptionLockedError`. Credential-writing helpers throw when encryption cannot complete. Callers must propagate that failure and leave their existing persisted record intact.
