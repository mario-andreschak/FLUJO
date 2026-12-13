# Long commands in the Bash app

A command an AI runs with the Bash app's `run` tool can take minutes or hours
(a build, a test suite, a download). While a tool call runs, the AI waits for
its answer and cannot react, so it could not notice that a command hangs.

## What happens now

`run` waits for the command for up to `yieldAfter` seconds (default 120). A
command that ends sooner answers as before. A command still running then:

- keeps running, now as a background session of the same caller (the run or
  chat that started it), exactly like one started with `start`;
- the call returns `running: true`, its `sessionId`, the output so far and a
  hint naming the next calls.

The AI then decides what to do: `wait` with that `sessionId` to keep waiting
(`output: "delta"` returns only what is new), `status` to look,
`write_stdin` to answer a prompt, or `kill` to stop it. Every `wait` sends the
new output live to the chat, the same way `run` does.

The command's own `timeout` still applies after the hand-back. When the
timeout is shorter than `yieldAfter`, nothing changes: the call ends at the
timeout as before. `yieldAfter: -1` waits for the end of the command.

A background session ends with its run, like every non-detached session (see
the session lifecycle in `mcp-servers/bash/src/tools.ts`). When the Bash app
already holds its maximum number of live sessions, `run` keeps waiting instead
of handing back, so a full table never refuses or breaks a command.

## In a code-mode program

A program awaits `tools.bash.run(...)` like any tool. A long command returns
the `running: true` value too, and the program can call
`tools.bash.wait({ sessionId, timeout })` itself or return the session id so
the AI decides after the program ends.

## How other agents do it

- Codex `exec_command` returns after a short yield time (about 10 seconds by
  default) with the output so far and a session id; the model polls it with
  `write_stdin` and empty input, or sends input.
- Claude Code's Bash tool has a time limit (2 minutes by default, 10 at most)
  and a background mode; the model reads a background command's output later
  and is told when it ends.

FLUJO's Bash app already had both pieces (`start`, `wait`, `status`, `kill`);
`run` now hands over to them by itself. 120 seconds is longer than Codex's
yield, so short and medium commands still answer in one call and the AI is not
woken for every build step.

## Tests

`__tests__/mcp/bashTools.test.ts`, "bash run hands a long command back to its
caller": the hand-back with the output so far, waiting on the session for the
rest, only the caller reaching the session, a quick command answering in one
call, `yieldAfter: -1`, and the timeout applying after the hand-back.
