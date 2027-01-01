# Tests of pages begin on December 30, 2026, not on the day they run

FLUJO leaves the year out of dates of this year. Tests with fixed dates in 2026
therefore broke on January 1, 2027, all at once, and held a release back.
`pagesLiveOnOneDay` moves the calendar of every test under
`__tests__/frontend/`; time goes on as usual. A test that needs another day
says so with `jest.useFakeTimers({ now })`.

Enforced by:
- `__tests__/frontend/pagesLiveOnOneDay.test.ts`
- `pagesLiveOnOneDay` in `jest.setup.ts`
