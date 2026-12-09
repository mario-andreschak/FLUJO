# A release issue someone else closed comes back while its problem holds

When #1696 merged, its text "the supervisor closes #1692" made GitHub close
the release issue for 3.49.2, whose problem still held. The supervisor only
read open issues, so it would have opened a second issue for the same
version, or said nothing once the version left its watch window (#1697).

The supervisor now also reads release and rerun issues closed in the last
three days by anyone but itself. While what such an issue reports still
holds, it reopens it with a one-line note and keeps writing there. It never
closes an issue that is already closed. An issue it closed itself, or one a
person closed as "not planned", stays closed.

Enforced by:
- `scripts/release-supervisor.test.mjs`
- `SUPERVISOR_LOGIN` in `scripts/release-supervisor.mjs`
