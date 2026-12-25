# Both launchers give FLUJO the same time to end, and then end it with everything it started

`npm start` and Docker used `scripts/launch-next.mjs`, which ended a server after
10 seconds although the server itself allows its tools 20, and it ended only that
one program: what the tools had started went on. `bin/flujo.mjs` waited long
enough and followed the programs. Both now use `stopServerWithLauncher`. Docker's
own 10 seconds would cut that short too, so `docker-compose.yml` sets a longer
`stop_grace_period`.

Enforced by:
- `scripts/bootstrap-launcher.test.mjs` (both launchers, a tool with two programs of its own)
- `scripts/smoke-container-image.test.mjs`
- `scripts/smoke-container-image.mjs` (an ordinary `docker stop` in the nightly check)
- `stopServerWithLauncher` in `bin/server-stop.mjs`
