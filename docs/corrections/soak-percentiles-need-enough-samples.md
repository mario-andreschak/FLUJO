# A soak percentile needs enough samples, and memory is read after a full garbage collection

The Persona soak measured a daily "p95" for writing a runtime event and for
memory search from only 5 samples. A nearest-rank p95 of 5 samples is simply
the slowest one, so one slow disk write on a busy CI runner failed the whole
release check (#1677). Its memory check read the process size at a random
moment, so garbage still waiting to be collected could look like a leak: in
the 3.49.4 run the heap kept returning to about 220 MB, yet the check failed.

`percentile` in `__tests__/enduringAgents/soak/metrics.ts` refuses fewer
samples than the percentile needs (20 for a p95), and the evidence check
rejects a run that took fewer. The soak takes 50 samples a day. A window of
daily figures uses `median`, which accepts a single day. Read memory with
`retainedMemoryUsage`, which collects garbage first. Do not fix a flaky
percentile by raising its limit.

Enforced by:
- `scripts/persona-soak-numeric-evidence.test.mjs`
- `percentile` in `__tests__/enduringAgents/soak/metrics.ts`
