import path from 'path';
import { isLocalHost } from '../shared/utils/elicitationUrl';

/**
 * Central resolver for the two directories FLUJO cares about at runtime.
 *
 * Historically everything was `process.cwd()`-relative, which is correct for a
 * plain `git clone` + `npm start` install (code and data live together in the
 * repo). The Docker image (#57) and the npm package (#59) both need to keep
 * *writable user data* out of the (effectively read-only) application install,
 * so this module draws the line between the two:
 *
 *   - APP dir  — where the code + built assets live (package.json, .next, and,
 *                for a git checkout, .git + the update scripts). Read-only in a
 *                packaged install.
 *   - DATA dir — the parent of the workspace namespace (`workspaces/`) and its
 *                installation-wide layout metadata. A named volume in Docker,
 *                ~/.flujo for the npm package.
 *
 * By defaulting the DATA dir to the APP dir, a git-checkout keeps its data root
 * beside the application and the self-updater keeps working. Workspace-owned
 * state lives below <data>/workspaces/<workspace>; the layout migration owns the
 * move from historical <data>/db and <data>/mcp-servers locations.
 */

/**
 * Where FLUJO's application code lives — the directory it was launched from.
 * Holds package.json, the built `.next` output and (in a git checkout) `.git`
 * plus the update scripts. Never write user data here in a packaged install.
 */
export function getAppDir(): string {
  return process.cwd();
}

/**
 * Parent directory for FLUJO's workspace data and layout metadata.
 *
 * Defaults to the app dir for a plain git checkout. Set FLUJO_DATA_DIR to
 * relocate the complete workspace namespace (this is how the `npx flujo` and
 * Docker distributions keep writable data out of the read-only application
 * install, e.g. ~/.flujo or a mounted /app/data volume).
 *
 * FLUJO_PARENT_DATA_DIR is an internal process-boundary marker. Managed MCP
 * children deliberately receive their selected workspace as FLUJO_DATA_DIR so
 * standalone packages keep their existing contract. If one of those children
 * launches FLUJO again, the marker lets this resolver recover the installation
 * root instead of appending `workspaces/<workspace>` a second time. Operators
 * should continue configuring FLUJO_DATA_DIR; a nonblank internal marker wins.
 */
export function getDataDir(): string {
  if (productionDataDir !== undefined) return productionDataDir;
  const parent = process.env.FLUJO_PARENT_DATA_DIR;
  const custom = process.env.FLUJO_DATA_DIR;
  const dir = parent && parent.trim().length > 0 ? path.resolve(parent)
    : custom && custom.trim().length > 0 ? path.resolve(custom) : getAppDir();
  // A running production server never changes its environment or folder, and
  // every storage path starts here: reading the environment each time cost a
  // burst of chats more than any single step (#757). Tests and development
  // change it between runs, so they keep reading it.
  if (process.env.NODE_ENV === 'production') productionDataDir = dir;
  return dir;
}
let productionDataDir: string | undefined;

/**
 * Base URL of the Ollama server FLUJO should talk to for local models.
 *
 * Defaults to Ollama's standard local endpoint. The Docker/compose distribution
 * sets FLUJO_OLLAMA_URL to the sidecar service (e.g. http://ollama:11434), since
 * `localhost` inside a container is the container itself, not the Ollama one.
 *
 * The returned value has no trailing slash, so callers can append `/api/...` or
 * `/v1` without doubling up.
 */
export function getOllamaUrl(): string {
  const custom = process.env.FLUJO_OLLAMA_URL;
  const base = custom && custom.trim().length > 0 ? custom.trim() : 'http://localhost:11434';
  return base.replace(/\/+$/, '');
}

/** Whether that is this computer, or a container beside this one. */
export function isOllamaHere(): boolean {
  const url = getOllamaUrl();
  if (!URL.canParse(url)) return false;
  const { hostname } = new URL(url);
  return isLocalHost(hostname) || hostname === 'host.docker.internal' || !/[.:]/.test(hostname);
}

/** An explicitly configured Ollama endpoint (for example a Docker sidecar) is offered even while it starts. */
export function isLocalModelsEnabled(): boolean {
  return Boolean(process.env.FLUJO_OLLAMA_URL?.trim());
}

export type InstallMode = 'git' | 'container' | 'npm' | 'desktop';

/**
 * How this FLUJO instance was installed — this decides whether and how it can
 * update itself. The update route and Settings UI switch on this single value
 * instead of scattering env-var checks around the codebase.
 *
 *  - 'container': running inside the official Docker image (FLUJO_CONTAINER=1).
 *                 Updating means pulling a newer image.
 *  - 'desktop':   started by the FLUJO desktop app, which sets FLUJO_DESKTOP=1
 *                 and updates itself together with the FLUJO it carries.
 *  - 'npm':       installed as an npm package; the `flujo` bin wrapper sets
 *                 FLUJO_NPM=1. Updating means reinstalling the package.
 *  - 'git':       a git checkout (the default). The in-app git-pull updater
 *                 applies — the route still confirms an actual .git repo before
 *                 running git, so a source download without .git degrades safely.
 */
export function getInstallMode(): InstallMode {
  if (process.env.FLUJO_CONTAINER) {
    return 'container';
  }
  if (process.env.FLUJO_DESKTOP) {
    return 'desktop';
  }
  if (process.env.FLUJO_NPM) {
    return 'npm';
  }
  return 'git';
}
