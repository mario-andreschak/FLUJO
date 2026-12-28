# Persistent flow KV state

`${kv:NAME}` reads a small persistent value and `captureKv` writes one. KV is cross-run state: use `${var:NAME}` and `captureVariable` when a value only needs to travel between steps in the current run.

KV scopes are explicit when long-lived behavior matters:

- `folder/NAME` (or a bare `NAME`) shares a board with flows in the same folder.
- `flow/NAME` is private to one flow.
- `global/NAME` is shared by the whole FLUJO instance.

Folder boards are identified from a hash of the folder name. Renaming a folder therefore starts using a new board; it does not migrate existing values. Prefer `flow/` or `global/` when a key must survive a folder rename, and choose `global/` only when instance-wide sharing is intentional.

Missing, invalid, or unreadable values resolve to an empty string so a run can continue. A short read error, for example while a virus scanner holds the file, is waited out first. A write never replaces values FLUJO could not read: while the file stays unreadable, the write fails and the saved values stay as they are. Flow validation warns about invalid names; authors should make state dependencies explicit in the flow description or node instructions.

If the file of a board is damaged, FLUJO keeps it beside the original as `index.json.corrupted.<time>.bak`, starts with an empty board and leaves a ticket on the Home page that names the file.
