# What a command line may do without a question is found out by running it in the real shells, not by reading the reader

Two reviews of `shellLine.ts` found ways to hide a second command, a changed folder or a changed variable from it: `[[ a || rm … ]]` where `/bin/sh` is dash, a loop whose second turn runs in another folder, `read "f"`. Each looked right to whoever wrote it. The shells themselves find such cases in seconds.

When the test names a line, teach the reader what the shell does there, or let it give up: giving up asks. Never take the line or the sign out of the test.

Enforced by:
- `__tests__/approvals/realShell.test.ts`
- `__tests__/approvals/needsApproval.test.ts`
