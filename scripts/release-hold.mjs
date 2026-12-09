#!/usr/bin/env node
// The release stop switch (#1657): while any open issue carries the `release-hold` label, nothing
// reruns or dispatches a release run by itself. Closing that issue, or removing the label, lifts it.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readGitHub, reasonOf } from './github-run-watch.mjs';

export const RELEASE_HOLD_LABEL = 'release-hold';
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;

const runGh = (command, args) => execFileSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).trim();

/**
 * Reads the stop switch. A switch that cannot be read throws rather than counting as lifted;
 * brief GitHub outages are waited out first.
 * @returns {Promise<{ held: boolean, issue?: number, reason?: string }>}
 */
export async function releaseHold({ repo, run = runGh, wait, now } = {}) {
  if (!REPOSITORY.test(repo ?? '')) throw new Error(`The release-hold check needs the repository as owner/name, got ${repo}.`);
  const output = await readGitHub(() => run('gh', ['issue', 'list', '--repo', repo, '--label', RELEASE_HOLD_LABEL,
    '--state', 'open', '--limit', '100', '--json', 'number,title,url']), { what: `reading the ${RELEASE_HOLD_LABEL} issues`, wait, now })
    .catch((error) => { throw new Error(`Could not read the ${RELEASE_HOLD_LABEL} issues of ${repo} (${reasonOf(error)}).`, { cause: error }); });
  let issues;
  try {
    issues = JSON.parse(output);
  } catch {
    throw new Error(`GitHub answered the ${RELEASE_HOLD_LABEL} issue list with something that is not JSON.`);
  }
  if (!Array.isArray(issues) || issues.some((issue) => !Number.isSafeInteger(issue?.number))) {
    throw new Error(`GitHub answered the ${RELEASE_HOLD_LABEL} issue list in an unexpected shape.`);
  }
  if (issues.length === 0) return { held: false };
  const [oldest] = [...issues].sort((a, b) => a.number - b.number);
  return {
    held: true,
    issue: oldest.number,
    reason: `Releases are on hold by #${oldest.number} "${oldest.title}" (${oldest.url}). Close it or remove its ${RELEASE_HOLD_LABEL} label to let automatic reruns go on.`,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repoFlag = process.argv.indexOf('--repo');
  const repo = repoFlag >= 0 ? process.argv[repoFlag + 1] : process.env.GITHUB_REPOSITORY ?? 'mario-andreschak/FLUJO';
  releaseHold({ repo }).then(
    (hold) => { console.log(JSON.stringify(hold)); },
    (error) => { console.error(`Could not read the release stop switch: ${error.message}`); process.exitCode = 1; },
  );
}
