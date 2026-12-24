# Screens take their text from the catalogs in all seven languages, never English written into the page

Users and sign-in, owner sign-in and pairing, the big tutorial, Meetings, World, the first loading screen,
Improve agents, snapshot storage and Ask FLUJO showed English to every language
(#1563). Their text now comes from `src/frontend/i18n/catalogs`, one row per
text with English, Spanish, German, French, Italian, Portuguese and Chinese.
The Meetings catalog's `m()` needs all seven, so a row with only English does
not compile. In those folders, plain text written straight into the JSX fails
lint: add a catalog row and show it with `t()`.

The same now holds for words anywhere in `src/app` and
`src/frontend/components`: text between tags, `label`, `title`, `aria-label`
and `alt`, and a `placeholder` that is a sentence. Signs, examples such as a
web address, and the names listed in `eslint.config.mjs` stay as they are.

Enforced by:
- `react/jsx-no-literals` in `eslint.config.mjs`
- `flujo/ui-text-from-catalogs`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/i18n.test.ts`
