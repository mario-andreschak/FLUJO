# A tool server that is switched off leaves none of its programs running

Many tool servers start through a wrapper such as `npx` or `uvx`, and some open
a browser in a process group of its own. The MCP library ends only the first
program, and its programs lead no group a signal could reach. On Mac and Linux
the real server went on running after it was switched off, after a failed
connect and after the end of FLUJO (#2017).

Every local tool server therefore gets `attachWholeServerEnd` right after its
transport is created, and it is ended only through `endStdioServer`. Both follow
the programs with `ProcessTree`, the same way the launcher ends a hanging FLUJO.
On Windows `taskkill` finds only what hangs on a program that still runs, so what
a starter left behind went on. There a program names the one that started it also
after that one has ended, and `ProcessTree` compares the times: a program counts
only when it started while its starter surely had that number. What a server
leaves running in its own group that ends without being asked is ended too.

A server that ends by itself keeps what it put in a group of its own, such as
the person's browser; on Windows that is a program with a window of its own.
Only a program the computer reports as gone counts as ended: one that cannot be
looked at stays in the tree.

Enforced by:
- `__tests__/mcp/mcpConnectionLifecycle.test.ts` (real programs that ignore the stop signal, with both generations of the MCP library)
- `scripts/launcher-process-tree.test.mjs`
- `attachWholeServerEnd` in `src/backend/services/mcp/stdioProcess.ts`
