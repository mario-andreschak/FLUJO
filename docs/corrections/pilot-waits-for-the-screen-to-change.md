# A scripted pilot step waits for what its click changed, and its checks prove this run's result

Wait for the change the click causes (a new debugger stop, a closed panel, the reply it sent for),
never for buttons merely being on, and check text that belongs to this run, not text left over
from earlier tasks. In #1647 the pilot read lit debugger buttons as "the next stop is showing",
checked stale views, stepped the run to its end and timed out. Its receipt check could also pass
on the practice note read in Tasks 3 and 4. An earlier change (e9bdf529) fixed a guessed cause
instead, and the failure came back three times; the wide-screen "Debugger armed" check now makes
that guess fail loudly.

Enforced by:
- `scripts/scripted-pilot/tasks.test.mjs`
- `debuggerMovedOn` in `scripts/scripted-pilot/tasks.mjs`
- `lastToolResultShows` in `scripts/scripted-pilot/tasks.mjs`

Verified by:
- `npm run pilot:scripted`
