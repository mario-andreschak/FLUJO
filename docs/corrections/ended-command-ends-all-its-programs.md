# Ending a shell command ends every program it started, and the answer "killed" is given only when none is left

On Windows, `taskkill /T` follows parent links and reports success even when it
misses programs. Git Bash starts `npm` in a new process and ends the old one,
so the link is broken: a stopped `npm ci` ran on and overloaded the computer.
`start /b` and `Start-Process` break the link too. So each command gets a mark
in its environment that its programs inherit, and the bash server looks for
that mark. Start and end commands only through `commandPrograms.ts`, never with
`spawn` and `killProcessTree` directly.

On Mac and Linux a command leads a process group. A program in it may ignore the
polite stop and outlive the shell, so the shell's own end must not cancel the
hard stop: `killProcessTree` keeps it until the group is empty, and
`killProcessTreeAndWait` reports the end only then.

Enforced by:
- `scripts/bash-ends-started-programs.test.mjs` (real commands in Git Bash, PowerShell and cmd: kill, time limit, cancelled call, stopped chat)
- `__tests__/mcp/bashTools.test.ts`, `__tests__/process/mcpSharedKillProcessTree.test.ts` and `__tests__/process/killProcessTree.test.ts` (a program that ignores the stop signal)
- `endCommandAndWait` in `mcp-servers/bash/src/commandPrograms.ts`
