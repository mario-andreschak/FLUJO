# A corrected message takes its files along

Correcting a message, "Answer again" and "Go back" send the files of that message once more. FLUJO looked for them among
new uploads only, found none and refused the message. A file the chat already has is copied now (`copyFileFromPerson`),
also into another version of the chat, and so is a picture that an old chat holds in the message itself.

The whole text of a long document is kept beside the document under a name of its own. Under the same name it took the
place of the document.

Enforced by:
- `__tests__/chat/sendingIsSafe.test.ts`
