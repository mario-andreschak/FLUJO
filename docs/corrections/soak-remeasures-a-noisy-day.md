# A soak day that crosses a latency limit is measured again, not waived

The Persona soak failed the 3.49.6 release once because one day's event-write
p95 reached 209 ms on a shared CI runner, while the trend got faster and the
rerun passed (#1697). Garbage collection took about 3 ms that day, so the
time went to the machine, not to FLUJO.

`sampleP95BelowLimit` in `__tests__/enduringAgents/soak/metrics.ts` takes a
day's samples again while their p95 reaches the limit, up to
`eventAppendCost.maxDailyAttempts` measurements, and keeps the lowest. A pause
of the machine slows one measurement; a real slowdown slows every one. Every
measurement's raw samples go into the daily metric, and the artifact validator
recomputes them. At most one day in ten may need measuring again, so a slowdown
that comes and goes still fails. Do not raise the limit, drop the slowest day or rerun the
whole soak to get past a noisy day.

The resident-memory peak is not measured again: it is read after a full
garbage collection, and a busy machine cannot make this process hold more
memory. What earlier suites left in the process is read at the start and taken
off. The soak also runs first in `npm run test:enduring-agents`
(`scripts/isolated-test-sequencer.cjs`): memory a suite before it gave back to
the process could be used again without showing up in the measurement.

Enforced by:
- `scripts/persona-soak-numeric-evidence.test.mjs`
- `sampleP95BelowLimit` in `__tests__/enduringAgents/soak/metrics.ts`
