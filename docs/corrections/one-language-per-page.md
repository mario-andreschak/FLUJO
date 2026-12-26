# A page loads the words of one language

Every page brought the texts of all seven languages along: more than half of
what the first page sent, and seconds on a phone or a slow line. The build now
makes one file per language from the catalogs. A page shows words with
`useI18n()` and imports no catalog. How it works is in
`docs/contributing/texts.md`.

Enforced by:
- `@typescript-eslint/no-restricted-imports`
- `npm run check:page-words`
- `scripts/check-page-words.test.mjs`
- `__tests__/frontend/components/wordsOfThePage.test.tsx`
