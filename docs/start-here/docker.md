# Run FLUJO with Docker

## With the ready image

Make an empty folder with this file in it, named `docker-compose.yml`:

```yaml
services:
  flujo:
    image: ghcr.io/mario-andreschak/flujo:latest
    init: true
    stop_grace_period: 30s
    # The first port and FLUJO_PORT_ON_THIS_COMPUTER belong together: 127.0.0.1 lets only this computer in, and the setting
    # tells FLUJO so. When you open the port to others, make the setting empty: "".
    ports:
      - "127.0.0.1:4200:4200"
      - "127.0.0.1:4201:4201"
    environment:
      FLUJO_PORT_ON_THIS_COMPUTER: "127.0.0.1:4200"
    # The name FLUJO uses for this computer, for example to find Ollama on it. Docker on Linux does not know it by itself.
    extra_hosts:
      - "host.docker.internal:host-gateway"
    volumes:
      - flujo-data:/app/data
    restart: unless-stopped

volumes:
  flujo-data:
```

Start FLUJO in that folder, then open http://localhost:4200:

```bash
docker compose up --detach
```

Docker needs 1 GB of free memory for FLUJO, and 2 GB when your AIs use the browser.

## Build it yourself

With Git and Docker installed, get a copy of the repository and start FLUJO from its folder. The first build takes
about ten minutes:

```bash
git clone https://github.com/mario-andreschak/FLUJO.git
cd FLUJO
docker compose up --build
```

Keep the `--build`: a plain `docker compose up` starts the image it built before, also when the code is newer. It takes
only a moment when nothing changed. If you want the ready image later, replace the line `build: .` in this
`docker-compose.yml` with `image: ghcr.io/mario-andreschak/flujo:latest`; your data stays.

## Renew FLUJO

FLUJO says when there is [a newer version](new-versions.md) and shows the command to copy, because a container cannot
renew itself.

| Image | Command |
| --- | --- |
| The ready one | `docker compose pull; docker compose up --detach` |
| Built yourself | `git pull --ff-only; docker compose up --build --detach` |

Everything FLUJO keeps lies in the volume `flujo-data`, so it is still there afterwards, and after `docker compose down`.
The `docker-compose.yml` of the repository has three more volumes. They are older than `flujo-data`, and the chats, agents
and apps of an install from before stay in them. So keep that file, and do not replace it with the short one from the top of
this page: FLUJO would look empty. Nothing is gone when that happened. With the file of the repository everything is there again.

## Keep what is in an older container

Up to version 3.51 the `docker-compose.yml` of the repository kept chats, agents, apps and settings of each workspace, but
not what belongs to FLUJO as a whole: the list of people who sign in, the connections to your other machines, the accounts
for rented machines, the sign-in with Google and the start settings. The next update takes those away with the old container.
To take them along, do these steps once, **before** you update:

1. Pack them and get the new `docker-compose.yml`. `git stash` puts aside what you changed in the files of FLUJO, such as
   the port. If you changed nothing, it does nothing.

   ```bash
   docker compose exec flujo tar -C /app/data --exclude=./workspaces -cf /app/data/workspaces/from-old-container.tar .
   git stash
   git pull --ff-only
   ```

2. If you had changed `docker-compose.yml`, `git stash show -p` shows your changes. Write them into the new file. Leave its
   line `- flujo-data:/app/data` as it is. If your port is open to others, make its setting for that empty:
   `FLUJO_PORT_ON_THIS_COMPUTER: ""`.
3. Unpack them. Go on only when this shows no error:

   ```bash
   docker compose run --rm --entrypoint sh flujo -c "tar -C /app/data -xf /app/data/workspaces/from-old-container.tar"
   ```

4. Start the new version. With the ready image, the command is `docker compose pull; docker compose up --detach`.

   ```bash
   docker compose up --build --detach
   ```

5. Look whether everything is there. Then delete the packed file, because it holds keys too:

   ```bash
   docker compose exec flujo rm /app/data/workspaces/from-old-container.tar
   ```

If something is missing, the packed file still has it. See that `docker-compose.yml` has the line `- flujo-data:/app/data`,
do steps 3 and 4 again, and then `docker compose restart`.

If you start FLUJO with `docker run` and without a volume, Docker keeps nothing at all. Make the `docker-compose.yml` from
the top of this page in an empty folder. Then, in that folder, stop the old container (`flujo` stands for its name), copy
everything out of it and start the new one:

```bash
docker stop flujo
docker cp flujo:/app/data ./old-data
docker compose run --rm --user root --volume ./old-data:/old --entrypoint sh flujo -c "cp -a /old/. /app/data && chown -R node:node /app/data"
docker compose up --detach
```

Docker deletes a container that was started with `--rm` as soon as it stops. Copy first in that case, while no AI is
answering, and stop it afterwards.

FLUJO says on its page and in its log when something would be lost.

## Only this computer, or others too

Without sign-in, everybody who reaches FLUJO can run commands on it. So its ports are open for this computer only: that is
the `127.0.0.1` in front of them. `FLUJO_PORT_ON_THIS_COMPUTER` tells FLUJO about it, because from inside a container it
cannot see who calls. With both, you use FLUJO in Docker as you use it without. Without the setting, FLUJO takes you for a
stranger, and what belongs to the owner alone stays closed: chats of agents with memory, meetings, Machines, and backups of
agents.

If you use another port of this computer, change it in both lines: `"127.0.0.1:8080:4200"` and
`FLUJO_PORT_ON_THIS_COMPUTER: "127.0.0.1:8080"`.

To open FLUJO for others, make the setting empty (`FLUJO_PORT_ON_THIS_COMPUTER: ""`), turn on sign-in under
**Settings → People**, choose who can open it under **Settings → Privacy and access**, and only then take the `127.0.0.1`
out of the line of the port. Make the setting empty also when another program on this computer, such as a reverse proxy,
passes FLUJO on to others. Read [Network access](network.md) and the [security policy](../../SECURITY.md) first.

## An AI that runs on this computer

FLUJO looks for Ollama on the computer Docker runs on, so there is nothing to set. On Linux two things are different:

- Keep the lines `extra_hosts` in `docker-compose.yml`. An older file does not have them.
- Ollama answers only programs outside of Docker there. Set `OLLAMA_HOST` for it to the address Docker gives this computer,
  which is usually `172.17.0.1`, and start it again. [Ollama's page](https://docs.ollama.com/faq) shows how.

When Ollama runs somewhere else, enter its address under **AI models → Add an AI → An AI that runs here**.

## Link it with other machines

The address Docker gives a container works only inside of Docker. So FLUJO does not offer it to other machines, and you name
the right one: open **Machines → This computer → How other machines reach this computer**, turn on **In the home network**,
and add these lines to `docker-compose.yml`, with the address of your computer in your network:

```yaml
    ports:
      - "4210:4210"
    environment:
      FLUJO_FLEET_PUBLIC_URL: "http://192.168.1.20:4210"
```

This port answers only to machines you linked. Tailscale or a Cloudflare tunnel work without it.

## More

- **Stopping** can take up to 30 seconds, because FLUJO saves its work and closes its tools first.
  The file gives it that time. With plain Docker, add `--stop-timeout 30` to `docker run`;
  otherwise Docker ends FLUJO after 10 seconds. With a full disk FLUJO still ends in that time, so make room before you
  stop it: a line on every page says what is not saved yet.
- **FLUJO may not write in its data folder**: this happens with a folder of your own instead of a volume. The page and the
  log show the command that helps. FLUJO opens by itself afterwards.
- **A certificate of your company** for apps over HTTPS: mount the file and set `FLUJO_EXTRA_CA_CERTS` to its path.
- **ChatGPT**: **Sign in with ChatGPT** shows a code. Open the page it names in your own browser, sign in there and enter
  the code.
- **Your Claude plan**: run `claude setup-token` on your own computer and paste the token when FLUJO asks for it, or
  pass it as `CLAUDE_CODE_OAUTH_TOKEN`.
- **Automations that watch a folder**, and AIs that read your files, see only what you mount into the container. The
  `docker-compose.yml` of the repository has examples.
- **Pages of apps** use the second port, 4201, each with an address of its own like `http://<name>.localhost:4201`. Keep
  both ports.

[Back to installation](install.md) · [Start here](README.md)
