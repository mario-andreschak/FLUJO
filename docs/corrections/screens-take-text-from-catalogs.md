# Screens take their text from the catalogs in all seven languages, never English written into the page

Users and sign-in, owner sign-in and pairing, the big tutorial, Meetings,
World, the first loading screen, Harness Lab, snapshot storage and Ask FLUJO
showed English to every language (#1563). Their text now comes from
`src/frontend/i18n/catalogs`, one row per text with English, Spanish, German,
French, Italian, Portuguese and Chinese. Plain JSX text and person-facing
`label`, `title`, `placeholder`, `aria-label` and `alt` attributes in
`src/app` and `src/frontend/components` must use a catalog row and `t()`.

Enforced by:
- `react/jsx-no-literals` and `no-restricted-syntax` in `eslint.config.mjs`
- `__tests__/i18n.test.ts`
