# Owner-only permission checks go through grantsOthers, because a Fleet machine's storage may not keep permissions

RunPod keeps a pod's `/workspace` on MooseFS, which shows every file as 0666
and every folder as 0777 whatever FLUJO sets (#1942). FLUJO refused its own
lock and key files there, so a RunPod machine made by Fleet never finished its
workspace setup, never opened its join code, and every link was answered with
"This invite does not match any invite of this machine."

At startup, a machine that Fleet made (a container with FLUJO as its only user)
now makes a file with 0600 in its data folder and reads the mode back. Only when
the bits stay set is that one file system remembered, and only there do the
owner-only checks accept them. Everywhere else the checks are unchanged. A raw
`stat.mode & 0o077` test would miss that and break the machine again.

Enforced by:
- `flujo/owner-only-mode-through-helper`
- `__tests__/utils/privateFileMode.test.ts`
