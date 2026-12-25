# A PowerShell script of FLUJO looks for commands only among PowerShell's own modules

FLUJO asks Windows PowerShell which programs run, opens its protected key with it and unpacks Node with it. The first
command of a script can make PowerShell read every module on the computer, also those other programs brought along, when
its own notes about them are missing. Measured on GitHub's machine: 22 seconds for each call, and stopping a tool server
took half a minute. Several checks had been given longer limits because of it. With this as the first line it is half a second:

`$env:PSModulePath = "$PSHOME\Modules"`

- Naming the module in front of the command (`CimCmdlets\Get-CimInstance`) is not enough: loading that module starts the
  same search.
- The terminal runs the person's own commands and leaves their modules alone.

Enforced by:
- `scripts/powershell-uses-its-own-modules.test.mjs`
