# What FLUJO saves for a person to read stores what happened, and the page says it in the reader's language

The server does not know who will read a saved text or in which language.
Tickets FLUJO filed itself held only a finished English sentence, so Home showed
English in every language (#2020). Such a record now stores what happened (a
kind and its details, `TicketEvent`), and the page writes the sentence from the
catalogs. The English text saved beside it is for programs that read the record,
and for a page that does not know the kind yet; a test keeps it equal to what
the page says in English. The same goes for an answer the server refuses: it
carries a code, and the page has the sentence. What started a run of an
automation, why it did not start and what is in its way are saved the same way
(`RunCause` and `AutomationReason`).

Enforced by:
- `__tests__/scheduler/runFacts.test.ts`
- `__tests__/frontend/automations/automationText.test.ts`
- `__tests__/flow/problemReportTickets.test.ts`
- `__tests__/flow/kvStore.test.ts`
- `__tests__/frontend/components/TicketCard.test.tsx`
- `__tests__/frontend/components/MCPCapabilitiesManager.test.tsx`
- `ticketEventText` in `src/frontend/utils/ticketText.ts`
