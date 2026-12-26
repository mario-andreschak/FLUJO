# When a computer is why its app cannot be used, FLUJO says which computer and what is wrong with it

The relay answers in `problem` why another computer cannot be called. A failed start of
its app keeps that reason (`awayFailure`): the chat, the Apps page and the AI name the
computer, and "Sign in" stands only where the app itself asks for it. An answer that
does not come is given up once the computer does not answer, except for a tool at work
(`fetchFromThere`). A short break of the line is waited out (`isBackSoon`); a new chat
may be started with such an app. Never read only the number of a refused request to `/api/fleet/machines/…/mcp/…`.

Enforced by:
- `__tests__/chat/worksWithoutAnAppOfAnotherComputer.test.ts`
- `__tests__/chat/shortBreakOfTheLine.test.ts`
- `__tests__/mcp/askAnotherComputer.test.ts`
- `__tests__/frontend/components/AppsPage/appsPage.test.tsx`
