# A question before FLUJO changes itself stands in the words of a person

"Use create_planned_execution in flujo?" with a line of cron is no question that a
person can answer. A new tool of FLUJO's own app gets a line in
`src/shared/flujoTools.ts` (does it only look, or change, start or send something) and,
unless it only looks, a question and a few words in seven languages in
`src/frontend/i18n/catalogs/flujoTools.ts`. Neither compiles without it. A tool that
only looks for something is never asked about, also in a chat that asks first.

Enforced by:
- `__tests__/approvals/flujoToolQuestions.test.ts`
- `__tests__/frontend/chat/talk/cards.test.tsx`
