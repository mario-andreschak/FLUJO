# The key that opens saved values is worked out once for each key file

Working it out takes a tenth of a second on purpose. Done for every saved value that was
read, it made each step of a chat wait and all chats wait for one another.

Enforced by:
- `defaultKeyring` in `src/utils/encryption/secure.ts`
- `__tests__/encryption/standardKeyWorkedOutOnce.test.ts`
