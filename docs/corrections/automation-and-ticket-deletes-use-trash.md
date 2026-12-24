# Automation and ticket deletes use trash

Deleting an automation or ticket must not be refused because it is running, selected or part of a large list. FLUJO moves it to durable trash at once, lets running work settle safely, and offers Undo with the stored restore id. Ticket deletion must stream or page over the records the person chose instead of imposing a fixed count limit.

Enforced by:
- `__tests__/scheduler/schedulerService.test.ts`
- `__tests__/backend/services/tickets.test.ts`
- `__tests__/api/tickets.route.test.ts`
- `__tests__/frontend/components/PlannedExecutionsRecovery.test.tsx`
- `__tests__/frontend/components/AllTicketsDialog.test.tsx`
- `__tests__/frontend/components/TicketsSection.test.tsx`
- `src/backend/services/scheduler/automationTrash.ts`
- `src/backend/services/ticket/index.ts`
