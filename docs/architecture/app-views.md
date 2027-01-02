# The views of apps

An app can bring pages of its own (MCP Apps): a file browser, a board, a live
browser. FLUJO calls such a page a view. This page says where views live, and
what has to stay true so that a person can move one without losing what they did
in it.

## One home

`src/frontend/appViews/LivingViews.tsx` stands once around every page. It draws
the running page of every view (`McpAppFrame`) into an element that is made for
that view, its box. Whoever shows a view, such as the card of a message, a side
of a chat, a window or a tile, only draws an empty place for it (`ViewPlace`),
and the box comes into that place.

- `boxes.ts` is the only file that moves a box. It uses `Element.moveBefore`,
  which moves an iframe without starting it again. Chromium and Firefox have it.
- Safari does not. There the app is told to put away its work, gets up to a
  second, is moved and begins again with the same result.
- While a view stands in one place, nothing around it may move in the document.
  Another order, another tab, folded, another size and full screen are all said
  in CSS. React puts list items in order with `insertBefore`, so a list of views
  is always drawn in the order of their ids and shown in another order with the
  CSS property `order`.

The rule `flujo/views-stay-in-their-box` refuses a second place that draws the
running page, and code that moves elements in `appViews`.

## What is known about a view

`views.ts` keeps all views of the window in one store. Where a view stands
(`spot`) and which chat it talks to (`chatId`) are two facts, and neither changes
the other.

| Place | `spot` | The app is told |
| --- | --- | --- |
| In the card of its message | `talk` | `inline` |
| On the page of its app | `page` | `inline` |
| Beside the chat, on four sides | `left`, `right`, `top`, `bottom` | `pip` |
| In a window above every page | `window` | `pip` |
| A tile of the dashboard | `dashboard` | `pip` |
| Full screen, and on a phone everything but the first two | any | `fullscreen` |

An app that does not know the place is told the nearest one it knows. What the
app asks for goes the same way: `pip` puts it beside the chat on the side used
last, `fullscreen` makes it large where it stands, `inline` brings it back to its
card.

- An app takes one result in its life. A later one starts its page again, so a
  view that runs goes on until the next answer is there (`asking.ts`).
- `beganIn` is the chat in which the view began. What the app opened there, such
  as a terminal, stays with that chat for good, also when the view is given away.
- What the view told the AI for the next message (`told`) moves with it to the
  chat it is given to (`giving.ts`).

## Running and resting

A view begins when somebody first sees it. Out of sight it goes on. When more
than sixteen run (more where the browser says it has the memory), the ones that
nobody has seen for the longest time rest: the app puts away its work, its page
is removed, and it begins again with the same result when somebody looks.
Closing a view removes its page, its listeners and its connection after the app
had its moment.

## What is remembered

| What | Where |
| --- | --- |
| Open views beside chats and in windows, with what they showed | this tab, over a reload (`keep.ts`) |
| The side used last, sizes, the views opened last | this device (`sides.ts`) |
| The dashboard | the server, for each person in each workspace |

After a reload a view shows its result of a chat again, or asks the tool again
when that tool says that it only reads. A tool that changes something is never
called again by itself.

The dashboard is one file, `dashboards.json` in the data of the workspace
(`src/backend/services/dashboard.ts`, `GET` and `PATCH /api/dashboard`). A window
sends only what changed there. What the person changed here and the server does
not know yet counts more than what the server says, and a tile taken off in one
window is not brought back by another (`src/frontend/appViews/dashboard.ts`). An
app that gets another name keeps its tiles (`followServerRenames`).

## Room

`fit.ts` decides what fits beside a chat: the talk keeps 420 px, a side has at
least 260 px, and what does not fit folds to its tabs. Below 900 px one side is
open at a time. On a phone a view has the whole screen, and a row below the head
of the chat leads to the open ones. Nothing stands over the message box.

## Checks

- `__tests__/chat/everydayViews*.test.tsx` and `everydayDashboard.test.tsx`: what
  a person does, with FLUJO's own pages and server.
- `e2e/features/app-views.spec.mjs`: the same walk in Chromium, Firefox and
  Safari's engine with the finished build. A click counter and a text in the app
  show that it is still the same page.
