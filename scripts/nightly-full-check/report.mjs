#!/usr/bin/env node
// After the nightly full check (verify-full.yml on its schedule), keep one GitHub issue in step with it:
// open it when the run fails, add a comment when it fails again, close it when a run passes. Before this,
// the journeys and the scripted pilot ran only on a release tag, so a wording change broke the release
// hours later (#1640). See docs/corrections/full-check-runs-nightly.md.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LABEL = 'nightly-full-check';
export const TITLE = 'Nightly full check fails on main';
const FAILED = ['failure', 'timed_out', 'startup_failure'];

/** Which jobs failed, from `gh run view --json jobs`. A cancelled or skipped job is not a failure. */
export function failedJobs(jobs) {
  return jobs.filter((job) => FAILED.includes(job.conclusion)).map((job) => job.name).sort();
}

/**
 * What to do with the one tracking issue. A cancelled run (a newer run on main replaced it) changes nothing.
 * @param {{ conclusion: string, failed: string[], runUrl: string, sha: string, open?: { number: number } }} input
 */
export function planReport({ conclusion, failed, runUrl, sha, open }) {
  const commit = sha.slice(0, 8);
  if (conclusion === 'success') {
    return open ? { type: 'close', number: open.number, body: `The nightly full check passed on ${commit}: ${runUrl}` } : { type: 'none' };
  }
  if (!FAILED.includes(conclusion)) return { type: 'none' };
  const jobs = failed.length ? failed.map((name) => `- ${name}`).join('\n') : '- (the run failed before any job finished)';
  const body = [
    `The nightly full check (\`verify-full.yml\`) failed on main at ${commit}.`, '',
    'Failed jobs:', jobs, '',
    `Run, logs and evidence: ${runUrl}`, '',
    'Fix it before the next release: the release runs the same check on its tag.',
  ].join('\n');
  return open ? { type: 'comment', number: open.number, body } : { type: 'create', title: TITLE, body };
}

function gh(args, run = execFileSync) {
  return run('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

export function main({ env = process.env, run = execFileSync, log = console.log } = {}) {
  const { GITHUB_REPOSITORY: repo, RUN_ID: runId, CONCLUSION: conclusion, HEAD_SHA: sha, RUN_URL: runUrl } = env;
  if (!repo || !runId || !conclusion || !sha || !runUrl) throw new Error('Set GITHUB_REPOSITORY, RUN_ID, CONCLUSION, HEAD_SHA and RUN_URL.');
  const failed = conclusion === 'success' ? [] : failedJobs(JSON.parse(gh(['run', 'view', runId, '--repo', repo, '--json', 'jobs'], run)).jobs ?? []);
  const [open] = JSON.parse(gh(['issue', 'list', '--repo', repo, '--label', LABEL, '--state', 'open', '--json', 'number', '--limit', '1'], run));
  const action = planReport({ conclusion, failed, runUrl, sha, open });
  if (action.type === 'create') {
    gh(['label', 'create', LABEL, '--repo', repo, '--force', '--color', 'B60205', '--description', 'The nightly full check failed on main'], run);
    gh(['issue', 'create', '--repo', repo, '--title', action.title, '--label', LABEL, '--body', action.body], run);
  } else if (action.type === 'comment') {
    gh(['issue', 'comment', String(action.number), '--repo', repo, '--body', action.body], run);
  } else if (action.type === 'close') {
    gh(['issue', 'close', String(action.number), '--repo', repo, '--comment', action.body], run);
  }
  log(action.type === 'none' ? `Nothing to report (${conclusion}).` : `${action.type}${action.number ? ` #${action.number}` : ''}`);
  return action;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
