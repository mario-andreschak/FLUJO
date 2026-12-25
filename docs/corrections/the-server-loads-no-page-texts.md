# The server loads the texts of the pages only for the one who asks for them

The list of tickets looks up the words of a few states when somebody searches.
For that it loaded all texts of FLUJO in seven languages, 2.6 MB, with its first
answer after every start, and held up everything else for 100 ms. In the backend
and in the routes write `await import('@/frontend/i18n/messages')` where the text is
needed; a type may be imported at the top.

Enforced by: `@typescript-eslint/no-restricted-imports`
