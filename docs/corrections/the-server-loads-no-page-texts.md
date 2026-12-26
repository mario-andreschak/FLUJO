# The server loads the texts of the pages only for the one who asks for them

The list of tickets looks up the words of a few states when somebody searches.
For that it loaded all texts of FLUJO in seven languages, 2.6 MB, with its first
answer after every start, and held up everything else for 100 ms. In the backend
and in the routes write `await import('@/frontend/i18n/messages')` where the text is
needed; a type may be imported at the top.

What a page uses, `i18n/loadedWords`, knows only the words that page has loaded.
Messages to phones took their words from there and said "phone.message.waits"
instead of "Needs you", so only the page itself may import it.

Enforced by:
- `@typescript-eslint/no-restricted-imports`
- `__tests__/phones/phones.test.ts`
