# Every reason FLUJO names has a sentence, and a page never shows the English words of the program

When FLUJO said no, many pages showed the English text a route answers for other
programs, or "Unknown error". Now a route answers that text plus a stable code
(`refusal()` in `src/shared/refusal.ts`), the catalogs hold the sentence
`problem.<code>` in all seven languages, and a page keeps `reasonOf(error)` and
shows it with `<Reason>`: the sentence first, the words of the program behind
"Details". A code without a sentence still gets a calm general one.

Enforced by:
- `flujo/reason-through-helper`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/architecture/refusalsHaveWords.test.ts`
