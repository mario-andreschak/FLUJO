# Locked keys close no more than what needs the keys

Whenever one person locked the keys, a window stood over the page of everybody in
the workspace. It did not say whose keys they were or who could open them, and it
stayed after they were open. `unlockServer` and `lockServer` now tell every
window (`keys`), and the window names the workspace and the people. A route that
only lets a signed-in person read asks `assertUnlocked({ toRead: true })`, so the
chats can be read meanwhile.

Enforced by:
- `__tests__/accounts/lockedKeys.test.ts`
- `__tests__/encryption/lockGate.test.ts`
- `__tests__/frontend/components/EncryptionAuthDialog.test.tsx`
