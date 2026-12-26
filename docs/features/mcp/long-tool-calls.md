# Long tool calls hand control back to the AI

While a tool call runs, the AI that made it waits for the answer and cannot
react. A tool that takes minutes (a browser action, a crawl, a web request, a
program from `run_tool_script`, a Bash command) therefore froze the AI until
it ended, with no chance to notice that it hangs.

## What happens now

FLUJO runs every tool call the AI makes in its own tool loop
(`src/backend/execution/flow/handlers/toolCallProcessing.ts`). A call to a
connected app's tool, or a `run_tool_script` / `call_tool` program, that is
still running after 150 seconds:

- keeps running;
- answers the AI with `running: true`, its `toolCallId`, the time so far and
  its newest live output (the progress messages the chat already shows);
- from then on the conversation's steps offer two tools:
  - `wait_tool_call {toolCallId, timeout}` returns the real result as soon as
    the call ends, or after `timeout` seconds (default 60) the time so far and
    the newest output, so the AI can wait again, do other work or cancel;
  - `cancel_tool_call {toolCallId}` stops it.

The AI can keep talking to the person, call other tools, or look at what the
running call has printed so far, and decide for itself whether it hangs.

A handed-back call ends with its run: when the AI gives its final answer, what
is still running is cancelled (`runOwnedWork.ts`). Stop in the chat cancels it
like any running call. The answer of a stopped call says who stopped it (the
person, an EMERGENCY automation, or the AI itself) and gives its last output
until then (`src/shared/utils/stoppedCall.ts`), so the AI can say later what it
had printed. That also holds for the calls an AI program of a subscription left
open (`stoppedCalls.ts`). A program (`run_tool_script`, `call_tool`) is
cancellable by its own id too, and cancelling it stops the tool it is waiting
for. A connected-app tool has no time limit by default. While a call is
silent, FLUJO asks the app every minute whether it is still there; the call ends
when the app is gone, or after an hour without any answer. A person can choose a
time limit for a step, and progress from the tool starts that time again.

Repeated "[command still running: …]" heartbeats replace each other in the
newest output, so the real output is not crowded out.

## What does not hand back

- FLUJO's own helpers (questions to the person, todo, handoffs, other agents,
  resources) answer at once or wait for a person.
- Runs under a lease (a Persona's core flow, an execution extension) keep
  waiting: their results must land in the same step.
- AI runtimes that run their own tool loop (Claude subscription, Codex,
  Antigravity) decide this themselves.
- A FLUJO restart loses the running calls; `wait_tool_call` then says so and
  the AI runs the tool again if it still needs it. `fleet_ask` is the exception:
  the other machine keeps its run, so `wait_tool_call` goes on waiting for it.

## Bash commands

The Bash app hands back on its own after 120 seconds
([bash-long-commands.md](bash-long-commands.md)) with a session the AI can
`wait` on, answer with `write_stdin` or `kill`. That comes first, so a Bash
command keeps its richer controls; the general hand-back covers every other
tool.

## Why 150 seconds

Codex hands a command back after about 10 seconds and Claude Code's Bash tool
gives up after 2 minutes unless it runs in the background. Each hand-back
costs the AI a turn, so FLUJO waits longer: ordinary calls still answer in one
step, and the Bash app's own 120 seconds come first.

## Tests

`__tests__/flow/toolHandBack.test.ts`: the "still running" answer with the
newest output, `wait_tool_call` before and after the end, a quick call
answering at once, `cancel_tool_call` on a tool and on a `call_tool` program
(which stops the tool it runs), collapsed heartbeat lines, the run's end
cancelling what is left,
and a leased run that keeps waiting.
