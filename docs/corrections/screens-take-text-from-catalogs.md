# Screens take their text from the catalogs in all seven languages, never English written into the page

Users and sign-in, owner sign-in and pairing, the big tutorial, Meetings, World, the first loading screen,
Harness Lab, snapshot storage and Ask FLUJO showed English to every language
(#1563). Their text now comes from `src/frontend/i18n/catalogs`, one row per
text with English, Spanish, German, French, Italian, Portuguese and Chinese.
The Meetings catalog's `m()` needs all seven, so a row with only English does
not compile. In those folders, plain text written straight into the JSX fails
lint: add a catalog row and show it with `t()`.

Enforced by:
- `react/jsx-no-literals` in `eslint.config.mjs`
- `__tests__/i18n.test.ts`
