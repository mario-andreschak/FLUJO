# A measuring or crash run on the owner's model never decrypts, reads, prints, stores or reuses its key: FLUJO opens the seeded entry itself, and the run fails when its evidence holds an Authorization header or anything shaped like a key

Live rounds for #1701 run on the owner's saved models. They are copied still
encrypted, with the system key the operating system keeps (`--seed-from` in the
eval runner, `COMPACTION_ACCEPTANCE_SEED_FROM` in the crash test), and only the
throwaway FLUJO opens them, as it does for the owner. The crash test's relay is
reached through a random path segment, forwards FLUJO's headers unread, keeps
none of them and looks nothing up with them; cost comes only from each reply,
and a missing one is unknown, never 0. Before a run ends, its evidence files are
scanned; a finding names the file and the kind of text, never the text, and
fails the run.

Enforced by:
- `scripts/evidence-secret-scan.test.mjs`
- `scanEvidence` in `scripts/evidence-secret-scan.mjs`
