const PRE_LIVE = new Set(['status: IN WORK', 'status: TESTING', 'status: LOCAL COMMIT']);
const LIVE = 'status: LIVE';

const FINISHES = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?):?\s+#(\d+)\b/gi;
const ONLY_PART = /\b(?:refs?|part of):?\s+#(\d+)\b/gi;
const STEP_TITLE = /\(([^()]*\b(?:plan PRs?|steps?|parts?)\b[^()]*)\)/gi;
const ANY_NUMBER = /#(\d+)\b/g;

const numbersIn = (text, pattern) => [...text.matchAll(pattern)].map((match) => Number(match[1]));

/**
 * The issue numbers a commit heading names, split into the ones the commit finishes and the ones it only does part
 * of: "Refs #N" or "part of #N" anywhere in the message, or "(#N plan PR 3)" or "(#N step 2)" in the heading.
 * "Fixes #N", "Closes #N" or "Resolves #N" always finishes #N.
 */
export function issueRefsIn(message) {
  const heading = message.split('\n', 1)[0];
  const finishes = new Set(numbersIn(message, FINISHES));
  const onlyPart = new Set([
    ...numbersIn(message, ONLY_PART),
    ...[...heading.matchAll(STEP_TITLE)].flatMap(([, inside]) => numbersIn(inside, ANY_NUMBER)),
  ]);
  const named = [...new Set(numbersIn(heading, ANY_NUMBER))];
  const isPart = (number) => onlyPart.has(number) && !finishes.has(number);
  return { finished: named.filter((number) => !isPart(number)), onlyPart: named.filter(isPart) };
}

/**
 * The text of the merged pull request a pushed commit came from. A squash merge keeps only the PR title in the commit,
 * so a "Refs #N" written in the PR description has to be read from the PR itself. `null` when GitHub can't say.
 */
async function mergedPullRequestText({ github, owner, repo, sha, core }) {
  try {
    const { data } = await github.rest.repos.listPullRequestsAssociatedWithCommit({ owner, repo, commit_sha: sha });
    return data.filter((pr) => pr.merged_at).map((pr) => `${pr.title ?? ''}\n\n${pr.body ?? ''}`).join('\n\n');
  } catch (error) {
    core.info(`${sha.slice(0, 8)}: could not read its pull request (${error.status ?? error.message}).`);
    return null;
  }
}

/** Marks the issues a push to main finishes live and closes them. An issue the push does only part of stays open. */
export async function markIssuesLive({ github, context, core }) {
  const { owner, repo } = context.repo;
  const finished = new Set();
  const onlyPart = new Set();
  const unread = new Set();
  for (const commit of context.payload.commits ?? []) {
    const message = commit.message ?? '';
    const pullRequest = commit.id ? await mergedPullRequestText({ github, owner, repo, sha: commit.id, core }) : '';
    const refs = issueRefsIn(pullRequest ? `${message}\n\n${pullRequest}` : message);
    const saysFinished = new Set(numbersIn(message, FINISHES));
    for (const number of refs.finished) {
      (pullRequest === null && !saysFinished.has(number) ? unread : finished).add(number);
    }
    refs.onlyPart.forEach((number) => onlyPart.add(number));
  }
  for (const number of onlyPart) {
    if (!finished.has(number)) core.info(`#${number}: only part of it landed; leaving it open.`);
  }
  for (const number of unread) {
    if (!finished.has(number)) core.info(`#${number}: its pull request could not be read; leaving it open.`);
  }
  if (finished.size === 0) {
    core.info('No pushed commit heading names an issue it finishes; nothing to do.');
    return;
  }

  for (const number of finished) {
    let issue;
    try {
      ({ data: issue } = await github.rest.issues.get({ owner, repo, issue_number: number }));
    } catch (error) {
      core.info(`#${number}: not found (${error.status}); skipping.`);
      continue;
    }
    if (issue.pull_request) {
      core.info(`#${number}: is a PR; skipping.`);
      continue;
    }
    const labels = issue.labels.map((label) => (typeof label === 'string' ? label : label.name));
    const staleStatuses = labels.filter((label) => PRE_LIVE.has(label));
    if (staleStatuses.length === 0) {
      core.info(`#${number}: no pre-live status label; leaving untouched.`);
      continue;
    }
    if (!labels.includes(LIVE)) {
      await github.rest.issues.addLabels({ owner, repo, issue_number: number, labels: [LIVE] });
    }
    for (const name of staleStatuses) {
      await github.rest.issues.removeLabel({ owner, repo, issue_number: number, name });
    }
    await github.rest.issues.update({ owner, repo, issue_number: number, state: 'closed', state_reason: 'completed' });
    core.info(`#${number}: marked LIVE and closed.`);
  }
}
