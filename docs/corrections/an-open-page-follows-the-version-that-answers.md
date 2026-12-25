# An open page is loaded again when another version of FLUJO answers

A page kept the program of the version it was loaded from while the server
already ran another one, so its requests no longer fitted. The live connection
says which build answers, and `answeredBy` loads the page again when it is
another one than before.

Loading it again threw away what somebody was typing in a form that is not saved
yet, in every open window, minutes after a click somewhere else. So the page is
loaded by itself only when that loses nothing; otherwise one line says that
another version runs, and the person loads it.

Enforced by:
- `__tests__/frontend/components/RenewedNotice.test.tsx`
- `answeredBy` in `src/frontend/services/pageBuild.ts`
