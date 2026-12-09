# Native host process tests fail when a case stops advancing, not when a slow runner takes long

Release 3.49.4 stopped because one case in `nativeOriginalHost` crossed its
fixed 60-second limit (#1656). That runner was starved for several minutes:
every case in the file ran 3 to 41 times slower than usual, while the other
test files in the same job ran at normal speed. The case was still making
progress, so it was slow, not stuck. A wall-clock limit cannot tell the two
apart.

Each case records the steps it reaches. `watchProgress` fails a case once it
has been quiet for ten times as long as its own setup took on this machine,
and never less than the old per-case limit. The message lists the steps the
case reached. The per-test Jest limit is only a ten-minute ceiling. Give a new
case in this file at least one step marker between long waits.

Enforced by:
- `__tests__/flow/nativeOriginalHost.test.ts`
- `watchProgress` in `__tests__/flow/nativeOriginalHost.test.ts`
