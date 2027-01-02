# Both launchers give FLUJO the same time to end, and then end it with everything it started

`npm start` and Docker used `scripts/launch-next.mjs`, which ended a server after
10 seconds although the server itself allows its tools 20, and it ended only that
one program: what the tools had started went on. `bin/flujo.mjs` waited long
enough and followed the programs. Both now use `stopServerWithLauncher`. Docker's
own 10 seconds would cut that short too, so `docker-compose.yml` sets a longer
`stop_grace_period`.

One more way to end is a FLUJO that stands still: it gives no sign of life for three minutes. It is watched in the same place
(`bin/server-watch.mjs`), and each launcher then starts it again the way it does after a change of version.

To know what a server started, a launcher looks at what runs on the computer. On Windows that is a program of its own,
and Windows lets nobody remove or replace the folder a program works in. So this program never works in FLUJO's folder,
and a launcher ends it before it ends itself: once FLUJO has stopped, its folder can be renewed or removed at once.

Enforced by:
- `scripts/bootstrap-launcher.test.mjs` (both launchers, a tool with two programs of its own, and a server that stands still)
- `scripts/server-watch.test.mjs` (what counts as standing still)
- `scripts/launcher-process-tree.test.mjs` (the look at what runs holds no folder and can be ended)
- `scripts/smoke-container-image.test.mjs`
- `scripts/smoke-container-image.mjs` (an ordinary `docker stop` in the nightly check)
- `stopServerWithLauncher` in `bin/server-stop.mjs`
