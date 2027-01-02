# The views that come with FLUJO say in the language of the person what they are for

The Dashboard offered "Interactive Terminal: A real PTY/ConPTY terminal with ANSI
rendering" in every language, because it showed the words an app has for
programs. "What it shows" at the browser listed 22 tools such as "Browser release
owner", and opening it asked for a picture of a page that was not open yet.

Show a view through `viewInWords` (`src/frontend/utils/shippedApps.ts`), and offer
only what `offeredBy` (`src/frontend/appViews/asking.ts`) leaves. The views of
FLUJO have buttons of their own, and a tool that an app made for its view alone
says nothing to a person. A new view of FLUJO needs its name and its sentence in
`catalogs/apps.ts`. One that has to wait says what it waits for.

Enforced by:
- `__tests__/frontend/appViews/ownViews.test.ts`
- `__tests__/chat/everydayViewsChosen.test.tsx`
