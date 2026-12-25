# Links to the data folder are followed once, at the start, and FLUJO then works with the real place

FLUJO refused a data folder that is a link or lies below one, although people
move `~/.flujo` to a bigger disk exactly that way, and macOS and some cloud
machines reach plain folders through links. Both launchers now follow the links
with `prepareRealFolder` before they do anything else. So the same folder
reached in two ways is one FLUJO, and code below the start keeps its rule that
no folder it writes to is a link. A link to a place that is not there, such as a
disk that is not connected, is named and FLUJO does not start: an empty FLUJO
would look like lost chats. Other versions are started with the real place as well,
because a version from before this rule refuses the link.

Enforced by:
- `scripts/canonical-data-root.test.mjs`
- `scripts/bootstrap-launcher.test.mjs` (both launchers, a second start through the link)
- `scripts/local-instance.test.mjs`
- `scripts/keeper.test.mjs`
