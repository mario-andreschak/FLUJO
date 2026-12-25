# A cloud machine keeps FLUJO's data in a real folder inside its volume, never at the volume's mount point, because a provider may mount a volume as a link

FLUJO 3.51.0 started its Modal machines with `FLUJO_DATA_DIR=/data`, the mount
point of the machine's volume. Modal mounts a volume as a link to
`/__modal/volumes/<id>`, FLUJO's workspace setup refuses a linked data folder,
so the machine never finished starting: its Fleet start never opened the join
code and every link answered "This invite does not match any invite of this
machine." The data folder is now `/data/flujo`, a real folder FLUJO makes
inside the volume. When a new machine refuses its link for good, the problem
now carries the machine's last output, so the next cause like this names itself.

That output named the next cause at once: a Modal Volume of version 1 refuses
hard links (`EPERM` on `link`), and FLUJO publishes its lock and key files with
them. Modal machines now get a Volume of version 2, where hard links work.

The next run copied the Codex login and FLUJO refused to save it: FLUJO checks
every folder above the Codex login, and `/data` is a link. A Modal machine now
starts FLUJO with the real path of its data folder (`pwd -P` in the start
command), so no folder above its data is a link. Since then every start of FLUJO
follows such links itself
(`docs/corrections/links-to-the-data-folder-are-followed-once-at-the-start.md`).

Enforced by:
- `__tests__/fleet/machines/modalAdapter.test.ts`
- `__tests__/fleet/machines/machines.test.ts`
