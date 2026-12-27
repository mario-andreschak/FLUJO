# A retried webhook delivery keeps one start

When a sender repeats a valid delivery key, every automation target derives the same start identity so a lost response cannot start the automation twice.

Enforced by:
- `__tests__/scheduler/webhookRoute.test.ts`
