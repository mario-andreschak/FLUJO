# One Windows permission helper answers many checks, and each check asks Windows again

A protected FLUJO reads its owner and approval files only while Windows lets
nobody else at them. Every such check used to start its own PowerShell, about a
hundred for one resource listing: a listing took half a minute, and the check
of the installed app in the full check twenty minutes (December 24, 2026).
Now `InspectionHelper` answers one check after another. It keeps no answer: the
account, the owner and the permissions are read again each time. A helper that
was cancelled, took too long or gave a wrong answer is ended and never asked
again.

File names travel to it as plain ASCII. Before, a Windows account name such as
"Müller" was garbled on the way, and every check of a protected FLUJO refused.

Enforced by:
- `__tests__/mcp/windowsPrivateAuthorityHelper.test.ts`
- `scripts/security/windows-private-authority-source-control.cjs`
- `WINDOWS_MCP_CHECKS` in `scripts/workflow-contract.mjs`
