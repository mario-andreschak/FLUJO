# The desktop app never leaves anyone in front of nothing

On Mac and Linux the app opened an empty FLUJO although `scripts/install.sh` had
installed one with all chats, and on Windows it did so after one damaged file. A
start without an answer said "starting" for ever, and closing the app hung for
ever when the system could not end the server.

`installedFlujo` reads the notes of both setups. A note that cannot be read is
never taken for "no FLUJO": it looks in the usual folder and then asks. The state
`late` tells that a start takes long while the app goes on waiting, and `stop`
settles even when nothing ends the process.

Enforced by:
- `desktop/test/environment.test.mjs`
- `desktop/test/server.test.mjs`
