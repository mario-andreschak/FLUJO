# A PowerShell command names its module

FLUJO asks Windows PowerShell which programs run, opens its protected key with it and unpacks Node with it. Since Windows
Server 2025, a command without its module (`Get-Process`) can make PowerShell look through every module on the computer first.
Measured on GitHub's machine: 22 seconds for each call. With the module in front
(`Microsoft.PowerShell.Management\Get-Process`) it is 0.3 seconds. Several checks had been given longer limits because of it,
and stopping a tool server took half a minute.

- Write the module in front of every command. `(Get-Command <name>).Source` says which one it is.
- `ForEach-Object`, `Where-Object` and `Out-Null` belong to PowerShell itself and need none.

Enforced by:
- `scripts/powershell-commands-name-their-module.test.mjs`
