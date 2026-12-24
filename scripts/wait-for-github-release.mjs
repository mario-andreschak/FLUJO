#!/usr/bin/env node
/**
 * The desktop apps are built while the installer is still being checked (desktop-app.yml starts with the tag). The
 * installer run creates the GitHub release, so attaching the apps waits here until that release can be seen.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { readGitHub } from './github-run-watch.mjs';
import { runReleaseCommand } from './npm-release.mjs';

const MINUTE = 60_000;
/** The installer run's longest way to the release ends well before this (installer-release.test.mjs keeps it so). */
export const RELEASE_WAIT_MS = 285 * MINUTE;
/** An installer run that ended without the release may be run again, so this long is waited for that. */
export const INSTALLER_SETTLES_MS = 20 * MINUTE;

const notFound = (error) => /HTTP 404/.test(`${error.stderr ?? ''} ${error.message}`);

/** Whether people can see this release. GitHub answers 404 for one that is missing or still a draft. */
export async function releaseIsPublished({ run, repository, tag, wait, now }) {
  try {
    return (await readGitHub(() => run('gh', ['api', `repos/${repository}/releases/tags/${tag}`, '--jq', '.draft']), { what: `reading the release ${tag}`, wait, now })).trim() === 'false';
  } catch (error) {
    if (!notFound(error)) throw error;
    return false;
  }
}

export async function waitForRelease({ run, repository, tag, wait = sleep, now = Date.now, log = console.log, limitMs = RELEASE_WAIT_MS, pauseMs = MINUTE }) {
  const startedAt = now();
  const installerRuns = async () => JSON.parse(await readGitHub(() => run('gh', ['api', `repos/${repository}/actions/workflows/installer.yml/runs?branch=${tag}&event=workflow_dispatch&per_page=20`,
    '--jq', '[.workflow_runs[] | {status, conclusion, updated_at, html_url}]']), { what: `listing the installer runs of ${tag}`, wait, now }));
  for (let said = false; ; said = true) {
    if (await releaseIsPublished({ run, repository, tag, wait, now })) return;
    const runs = await installerRuns();
    const quietSince = Math.max(startedAt, ...runs.map((item) => Date.parse(item.updated_at)));
    if (runs.every(({ status }) => status === 'completed') && now() - quietSince >= INSTALLER_SETTLES_MS) {
      throw new Error(`No installer run of ${tag} is going and the GitHub release is not there${runs.length > 0 ? `: ${runs.map((item) => `${item.html_url} ended ${item.conclusion}`).join(', ')}` : ''}. `
        + 'The apps are kept. Once the installer run has passed, the release supervisor runs this again and attaches them.');
    }
    if (now() - startedAt >= limitMs) throw new Error(`The GitHub release ${tag} did not appear within ${Math.round(limitMs / MINUTE)} minutes. Once the installer run has passed, the release supervisor runs this again and attaches the apps.`);
    if (!said) log(`Waiting for the installer run to create the GitHub release ${tag}.`);
    await wait(pauseMs);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  waitForRelease({ run: runReleaseCommand, repository: process.env.GITHUB_REPOSITORY, tag: process.env.GITHUB_REF_NAME })
    .catch((error) => { console.error(`::error::${error.message}`); process.exitCode = 1; });
}
