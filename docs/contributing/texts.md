# The words FLUJO shows

FLUJO speaks English, Spanish, German, French, Italian, Portuguese and Chinese.
All its words are in `src/frontend/i18n/catalogs`, one file per subject. Each
row has a name and the seven texts beside each other, always in this order:

```ts
'settings.title': ['Settings', 'Configuración', 'Einstellungen', 'Paramètres', 'Impostazioni', 'Configurações', '设置'],
```

A row with a missing text does not compile. `npm run check:unused` finds rows
nobody shows.

## Changing a word

Change the row and save. There is nothing to run: with `npm run dev` the open
page shows the new text, and a build takes it along.

## Room for a word

German, French and Portuguese texts are often half as long again as English
ones. `e2e/features/every-text-fits.spec.ts` opens every page, sheet and menu
with each text in the language in which it is longest, and names those that are
cut. Let a text wrap, or say it with fewer words.

## Showing a word

```tsx
const { t, tp } = useI18n();
t('settings.title');
t('nav.quickActions.openApp', { app: 'Mail' });
```

Code of the server takes the words of a person's language with
`await import('@/frontend/i18n/messages')`, where it needs them.

## How they get to the page

A page loads the words of one language, about 120 KB, never the catalogs. The
files in `src/frontend/i18n/words` only name a language. While FLUJO is built,
and with `npm run dev`, `scripts/words-of-a-language.cjs` fills them from the
catalogs. A short script at the top of the page finds the language of the person
and asks for its file, so it arrives together with the scripts of the page.

When somebody takes another language, the page keeps the old one until the file
of the new one is here, and tries again as long as it does not arrive. The words
that stand there before any file has come are in `catalogs/opening.ts`: every
page holds these few in all languages.

In tests of pages all languages are there at once (`__tests__/helpers/allWords.ts`).

After `npm run build`, `npm run check:page-words` tells whether the scripts of
the pages hold a second language.
