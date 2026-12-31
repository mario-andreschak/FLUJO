# FLUJO clears memory by asking V8 for its collector, never by measuring memory

`measureMemory` of Node's `vm` module clears memory too, but V8 can get into
an endless loop while it measures, and then all of FLUJO stands still. Two full
test runs hung that way, one on Node 22.23.4 and one on 24.24.0. On 24.24.0 a
small program with several contexts hung four times in four minutes, and never
in 2,300 calls of the collector.

Enforced by:
- `flujo/no-node-vm`
- `__tests__/utils/freeMemory.test.ts`
