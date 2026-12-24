# A tool server that is switched off leaves none of its programs running

Many tool servers start through a wrapper such as `npx` or `uvx`, and some open
a browser in a process group of its own. The MCP library ends only the first
program, and its programs lead no group a signal could reach. On Mac and Linux
the real server went on running after it was switched off, after a failed
connect and after the end of FLUJO (#2017).

Every local tool server therefore gets `attachWholeServerEnd` right after its
transport is created, and it is ended only through `endStdioServer`. Both follow
the programs with `ProcessTree`, the same way the launcher ends a hanging FLUJO.
A server that ends by itself keeps what it put in a group of its own, such as
the person's browser. Only a program the computer reports as gone counts as
ended: one that cannot be looked at stays in the tree.

Enforced by:
- `__tests__/mcp/mcpConnectionLifecycle.test.ts` (real programs that ignore the stop signal, with both generations of the MCP library)
- `scripts/launcher-process-tree.test.mjs`
- `attachWholeServerEnd` in `src/backend/services/mcp/stdioProcess.ts`
