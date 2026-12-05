# The WinGet setup step in CI signs in to GitHub with the workflow's own read-only token

Microsoft's WinGet setup looks up its latest version on GitHub. Without a
token it shares the request limit of the whole hosted test machine's address,
and the 3.48.13 Windows installer check failed on that limit (#1517). Every
step that runs `prepare-windows-installer-runner.ps1` passes
`GH_TOKEN: ${{ github.token }}`, so the setup asks GitHub signed in.

Enforced by:
- `scripts/workflow-contract.test.mjs`
- `assertSignedInWinGetSetup` in `scripts/workflow-contract.mjs`
