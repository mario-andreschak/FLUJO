# FLUJO reaches Google Antigravity only through the official agy over ACP: it never reads agy's sign-in files, never calls Google's internal Antigravity endpoints and never changes how agy names itself

Section 6 of Google's Antigravity terms allows the service only through the
ways Google offers. agy owns the Google sign-in and keeps it in the computer's
credential store; FLUJO asks agy to authenticate and nothing else. Copying the
sign-in file (any `*-oauth-token` name or `acp_token.json`), calling
`cloudcode-pa` / `v1internal` or Google's token service directly, passing
`--override_user_agent_name`, `--cloud_code_endpoint` or agy's internal-only
switches, setting `CLOUD_CODE_URL`, faking a remote session with
`SSH_CONNECTION`, forcing agy's file storage with `AGY_ACP_FORCE_FILE_STORAGE`,
or naming FLUJO as anything but `flujo` in `initialize` would each go around
that. FLUJO also removes `CLOUD_CODE_URL` from agy's environment. Tests and the
throwaway stand-ins (`scripts/agy-standin-preload.cjs`) may set
`SSH_CONNECTION` for a checked agy on a developer's computer, so agy never
offers a browser sign-in there; FLUJO's own code never does. The rule blocks
the known names, not every way to spell them.

Enforced by:
- `flujo/no-agy-credential-access`
- `__tests__/model/antigravityAcpConnection.test.ts`
- `__tests__/model/antigravityAcpProfile.test.ts`
