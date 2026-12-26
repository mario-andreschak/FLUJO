# Everything FLUJO keeps in Docker has a volume

An update of a container throws away what no volume keeps. FLUJO makes folders of its own beside the workspaces
(`fleet`, `antigravity`, `keys`, ...), and `docker-compose.yml` once kept only the workspaces. So both Compose files, the
one of the repository and the one in `docs/start-here/docker.md`, keep the whole data folder. What FLUJO keeps goes into
`getDataDir()` or the workspace, never into another place in the image. Where a data folder is not kept, FLUJO says on its
page and in its log what the next update takes away.

Enforced by:
- `__tests__/architecture/dockerFiles.test.ts`
- `__tests__/workspace/lostWithContainer.test.ts`
