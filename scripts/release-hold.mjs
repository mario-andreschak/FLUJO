#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { GitHubLoginError, readGitHub, reasonOf } from './github-run-watch.mjs';

export const RELEASE_HOLD_LABEL = 'release-hold';
export const HELD_EXIT_CODE = 2;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;

const runGh = (command, args) => execFileSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).trim();

const parsed = (output, what) => {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error(`GitHub answered the ${what} with something that is not JSON.`);
  }
};

/** @returns {Promise<{ held: boolean, issue?: number, reason?: string }>} */
export async function releaseHold({ repo, run = runGh, wait, now } = {}) {
  if (!REPOSITORY.test(repo ?? '')) throw new Error(`The release-hold check needs the repository as owner/name, got ${repo}.`);
  const read = (what, args) => readGitHub(() => run('gh', args), { what: `reading the ${what}`, wait, now }).catch((error) => {
    if (error instanceof GitHubLoginError) throw error;
    throw new Error(`Could not read the ${what} of ${repo} (${reasonOf(error)}), so releases count as held.`, { cause: error });
  });
  const issues = parsed(await read(`${RELEASE_HOLD_LABEL} issues`, ['issue', 'list', '--repo', repo, '--label', RELEASE_HOLD_LABEL,
    '--state', 'open', '--limit', '100', '--json', 'number,title,url']), `${RELEASE_HOLD_LABEL} issue list`);
  if (!Array.isArray(issues) || issues.some((issue) => !Number.isSafeInteger(issue?.number))) {
    throw new Error(`GitHub answered the ${RELEASE_HOLD_LABEL} issue list in an unexpected shape.`);
  }
  if (issues.length === 0) {
    const label = parsed(await read(`${RELEASE_HOLD_LABEL} label`, ['api', `repos/${repo}/labels/${RELEASE_HOLD_LABEL}`]), `${RELEASE_HOLD_LABEL} label`);
    if (label?.name?.toLowerCase() !== RELEASE_HOLD_LABEL) throw new Error(`GitHub answered the ${RELEASE_HOLD_LABEL} label in an unexpected shape.`);
    return { held: false };
  }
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
    (hold) => { console.log(JSON.stringify(hold)); if (hold.held) process.exitCode = HELD_EXIT_CODE; },
    (error) => { console.error(`Could not read the release stop switch: ${error.message}`); process.exitCode = 1; },
  );
}
