# FLUJO reaches Google Antigravity only through the official agy over ACP: it never reads agy's sign-in files, never calls Google's internal Antigravity endpoints and never changes how agy names itself

Section 6 of Google's Antigravity terms allows the service only through the
ways Google offers. agy owns the Google sign-in and keeps it in the computer's
credential store; FLUJO asks agy to authenticate and nothing else. Copying the
sign-in file, calling `cloudcode-pa` / `v1internal` directly, passing
`--override_user_agent_name` or `--cloud_code_endpoint`, faking a remote
session with `SSH_CONNECTION`, forcing agy's file storage with
`AGY_ACP_FORCE_FILE_STORAGE`, or naming FLUJO as anything but `flujo` in
`initialize` would each go around that. Tests may set `SSH_CONNECTION` for
agy runs on a developer's computer, so agy never offers a browser sign-in
there; FLUJO's own code never does.

Enforced by:
- `flujo/no-agy-credential-access`
- `__tests__/model/antigravityAcpConnection.test.ts`
- `__tests__/model/antigravityAcpProfile.test.ts`
