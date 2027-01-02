# A page that shows what apps offer follows the apps, and never looks only once when it opens

Whoever opened the Dashboard in the first seconds after the very first start read
"None of your apps brings a view yet" until the page was loaded again: the
ready-made apps were saved a moment later, and the page had looked only once.
An app that was slow, or that another window added, never appeared either.

Read such a list with `useUpToDate(['servers'], …)`, keep what each app said, and
ask only an app that is new or whose settings changed. Asking an app starts it,
and its start is a change of `connections`. So an app that did not answer is asked
again only after it was seen to be connected anew, or FLUJO would start it again
and again. `useMcpAppsDiscovery` does all of this.

Enforced by:
- `__tests__/frontend/hooks/useMcpAppsDiscovery.test.ts`
- `__tests__/chat/everydayViewsChosen.test.tsx`

Verified by:
- `docs/feature-map/steps/app-views-dashboard.json`
