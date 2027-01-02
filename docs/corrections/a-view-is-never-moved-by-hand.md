# A view is never put into the document twice or moved by hand

Three places drew the running page of an app, each with its own iframe. Putting a
view from the talk beside the chat started it again, and the person lost what
they had done in it. A list of views that React put into another order did the
same, because a browser starts an iframe again when it is moved the usual way.

Now `LivingViews` draws every view once and `boxes.ts` moves it. Show one with
`StandingView` or `ViewPlace`, put it elsewhere with `moveView`, and say another
order or size in CSS. `docs/architecture/app-views.md` has the whole picture.

Enforced by:
- `flujo/views-stay-in-their-box`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/chat/everydayViews.test.tsx`
- `__tests__/chat/everydayDashboard.test.tsx`
- `e2e/features/app-views.spec.mjs`
