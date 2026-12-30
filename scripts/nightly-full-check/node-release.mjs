/**
 * Does FLUJO still ship a Node without known security gaps? One issue is open from the night on which Node has published
 * a security release after the shipped one, until FLUJO ships it.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shippedNodeRuntimes } from '../verify-ci-node.mjs';

export const LABEL = 'node-security-release';
const RELEASES = 'https://nodejs.org/dist/index.json';

const numbers = (version) => version.replace(/^v/, '').split('.').map(Number);
function compare(one, other) {
  const [a, b] = [numbers(one), numbers(other)];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at < 0 ? 0 : a[at] - b[at];
}

/** The newest release on the line of `shipped`, when a security release came after `shipped`. */
export function releaseToMoveTo(releases, shipped) {
  const later = releases.filter(({ version }) => numbers(version)[0] === numbers(shipped)[0] && compare(version, shipped) > 0)
    .sort((a, b) => compare(b.version, a.version));
  return later.some(({ security }) => security) ? later[0] : undefined;
}

export function planNodeRelease({ releases, shipped, open }) {
  const newest = releaseToMoveTo(releases, shipped);
  if (!newest) return open && { do: 'close', number: open.number, body: `FLUJO ships Node ${shipped} now. No later security release of its line is out.` };
  const title = `Ship Node ${newest.version.slice(1)}: security releases came after ${shipped}`;
  if (open?.title === title) return undefined;
  const body = `The installers, the desktop app and the Docker image bring Node ${shipped}. Node has published security releases since then; the newest of the line is ${newest.version.slice(1)} (${newest.date}).\n\nHow to move: "Moving the shipped version" in \`docs/engineering/qualification/ci-node-runtime-verification.md\`.`;
  return open ? { do: 'edit', number: open.number, title, body } : { do: 'create', title, body };
}

const runCommand = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const readReleases = async () => (await fetch(RELEASES, { signal: AbortSignal.timeout(60_000) })).json();

export async function main({ repo = process.env.GITHUB_REPOSITORY, run = runCommand, read = readReleases, shipped = shippedNodeRuntimes().installer, log = console.log } = {}) {
  const [open] = JSON.parse(run('gh', ['issue', 'list', '--repo', repo, '--label', LABEL, '--state', 'open', '--json', 'number,title', '--limit', '1']));
  const action = planNodeRelease({ releases: await read(), shipped, open });
  if (!action) return log(`Node ${shipped}: nothing to say.`);
  if (action.do === 'create') run('gh', ['label', 'create', LABEL, '--repo', repo, '--force', '--color', 'B60205', '--description', 'Node published a security release that FLUJO does not ship yet']);
  if (action.do === 'create') run('gh', ['issue', 'create', '--repo', repo, '--title', action.title, '--label', LABEL, '--body', action.body]);
  if (action.do === 'edit') run('gh', ['issue', 'edit', String(action.number), '--repo', repo, '--title', action.title, '--body', action.body]);
  if (action.do === 'close') run('gh', ['issue', 'close', String(action.number), '--repo', repo, '--comment', action.body]);
  return log(`${action.do}: ${action.title ?? action.body}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
