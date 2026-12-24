#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { attemptFailures, failedBefore, failedBeforeText, failedJobsText, onlyLackedMachine, readGitHub, writeGitHub } from './github-run-watch.mjs';
import { runReleaseCommand } from './npm-release.mjs';
import { releaseIsPublished } from './wait-for-github-release.mjs';

const RED_LABEL = 'type: bug';
const MARKER = /<!-- desktop-app-red:(.*?) -->/;

/**
 * Keeps one issue per release about desktop apps that are missing. The release supervisor may run the build many times
 * while GitHub has no machine free, so the issue's text is brought up to date each time, and a comment is sent only when
 * other jobs are red than before. Only an app that really failed is called a bug. While the installer run has not made
 * the release, there is nothing to miss an app from, and the release's own issue says what is red.
 */
export async function reportMissingApps({ run, repository, runId, attempt, tag, wait }) {
  if (!await releaseIsPublished({ run, repository, tag, wait })) {
    console.log(`The release ${tag} is not there yet. Once its installer run has passed, the release supervisor runs this again, and what is still missing then is reported.`);
    return;
  }
  const title = `The desktop app is missing from release ${tag}`;
  const repo = ['--repo', repository];
  const found = await attemptFailures({ run, repository, runId, attempt, wait });
  const before = await failedBefore({ run, repository, runId, attempt, names: found.noMachine, wait });
  const red = [...new Set([...found.failed, ...before.map(({ name }) => name)])].sort().join(', ');
  const text = [
    `Not every desktop app of ${tag} could be built, checked and attached: https://github.com/${repository}/actions/runs/${runId}`,
    'The release itself is complete.',
    ...(found.failed.length > 0 ? [`${failedJobsText(found)} Re-run the failed jobs, or start "Desktop app" again on the tag, to add what is missing.`] : []),
    ...(found.noMachine.length > 0 ? [[`GitHub had no machine free for ${found.noMachine.join(', ')} on attempt ${attempt}, so nothing ran there and no FLUJO code failed in it.`, failedBeforeText(before),
      ...(onlyLackedMachine(found) ? ['The release supervisor runs it again by itself for a day or more.'] : [])].filter(Boolean).join(' ')] : []),
    'This issue closes by itself once every app is attached.',
    `<!-- desktop-app-red:${red} -->`,
  ].join('\n\n');
  const findIssue = () => JSON.parse(run('gh', ['issue', 'list', ...repo, '--state', 'open', '--search', `"${title}" in:title`, '--json', 'number,title,body'])).find((issue) => issue.title === title);
  const issue = await readGitHub(findIssue, { what: 'looking for the desktop app issue', wait });
  const label = (option) => (red ? [option, RED_LABEL] : []);
  if (!issue) {
    await writeGitHub(() => run('gh', ['issue', 'create', ...repo, '--title', title, '--body', text, ...label('--label')]), { what: 'opening the desktop app issue', done: () => Boolean(findIssue()), wait });
    return;
  }
  await writeGitHub(() => run('gh', ['issue', 'edit', String(issue.number), ...repo, '--body', text, ...label('--add-label')]), { what: 'updating the desktop app issue', wait });
  if (red && MARKER.exec(issue.body ?? '')?.[1] !== red) {
    await writeGitHub(() => run('gh', ['issue', 'comment', String(issue.number), ...repo, '--body', `What is red changed: ${red}. The text above is up to date.`]), { what: 'commenting on the desktop app issue', wait });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_REF_NAME: tag } = process.env;
  await reportMissingApps({ run: runReleaseCommand, repository, runId, attempt: Number(attempt), tag });
}
