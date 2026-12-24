# Scripts read the turn trace by its finished lines

FLUJO appends its turn trace (`FLUJO_TURN_TRACE_FILE`) one JSON line at a time while
the container smoke check, the flow-turn benchmark and the chat burst load test read
it. A read can catch the last line half-written, and parsing it failed the container
smoke check with "Unterminated string in JSON" on a pull request that changed nothing
there. Scripts read only the lines that already end in a line break; the line FLUJO is
still writing is read on the next pass.

Enforced by:
- `scripts/turn-trace-lines.test.mjs`
- `readTraceLines` in `scripts/turn-trace-lines.mjs`
