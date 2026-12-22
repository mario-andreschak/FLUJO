const LIVE = 'status: LIVE';
/**
 * The stages an issue goes through before it ships. Going live replaces them. "AWAITING TEST", "MANUAL TESTING
 * REQUIRED" and "BLOCKED" stay: they can still be true of a live issue.
 */
const STAGES = new Set([
  'status: IN PLANNING',
  'status: PLANNED',
  'status: IN WORK',
  'status: TESTING',
  'status: LOCAL COMMIT',
  'status: TEST SUCCESS',
  'status: TEST FAIL',
]);
const WORK_BEGUN = new Set(['status: IN WORK', 'status: TESTING', 'status: LOCAL COMMIT', 'status: TEST SUCCESS', 'status: TEST FAIL']);

const FINISHES = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?):?\s+#(\d+)\b/gi;
const ONLY_PART = /\b(?:refs?|part of):?\s+#(\d+)\b/gi;
const STEP_TITLE = /\(([^()]*\b(?:plan PRs?|steps?|parts?)\b[^()]*)\)/gi;
const ANY_NUMBER = /#(\d+)\b/g;

const numbersIn = (text, pattern) => [...text.matchAll(pattern)].map((match) => Number(match[1]));

/**
 * The issue numbers a commit message (followed by the text of its pull request) names, split into the ones it
 * finishes and the ones it only does part of. "Fixes #N", "Closes #N" or "Resolves #N" anywhere always finishes #N.
 * A plain "#N" in the heading finishes #N unless the text says "Refs #N" or "part of #N", or the heading says
 * "(#N plan PR 3)" or "(#N step 2)". A plain "#N" anywhere else only mentions #N.
 */
export function issueRefsIn(message) {
  const heading = message.split('\n', 1)[0];
  const finishes = new Set(numbersIn(message, FINISHES));
  const onlyPart = new Set([
    ...numbersIn(message, ONLY_PART),
    ...[...heading.matchAll(STEP_TITLE)].flatMap(([, inside]) => numbersIn(inside, ANY_NUMBER)),
  ]);
  const named = [...new Set([...numbersIn(heading, ANY_NUMBER), ...finishes])];
  const isPart = (number) => onlyPart.has(number) && !finishes.has(number);
  return { finished: named.filter((number) => !isPart(number)), onlyPart: named.filter(isPart) };
}

/**
 * The merged pull requests of this repository a pushed commit came from. A squash merge keeps only the PR title in
 * the commit and a merge commit's heading names only the PR, so a "Fixes #N" or "Refs #N" written in the PR
 * description has to be read from the PR itself. `null` when GitHub can't say.
 */
async function mergedPullRequests({ github, owner, repo, sha, core, isThisRepository }) {
  try {
    const { data } = await github.rest.repos.listPullRequestsAssociatedWithCommit({ owner, repo, commit_sha: sha });
    return data.filter((pr) => pr.merged_at && isThisRepository(pr.base?.repo?.full_name));
  } catch (error) {
    core.info(`${sha.slice(0, 8)}: could not read its pull request (${error.status ?? error.message}).`);
    return null;
  }
}

const CLOSING_ISSUES = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: 100, after: $after) {
        nodes { number repository { nameWithOwner } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

/** The issues of this repository GitHub closes when the pull request merges, also the ones linked to it by hand. */
async function issuesClosedBy({ github, owner, repo, number, core, isThisRepository }) {
  const issues = [];
  try {
    for (let after = null, more = true; more;) {
      const { repository } = await github.graphql(CLOSING_ISSUES, { owner, repo, number, after });
      const page = repository.pullRequest.closingIssuesReferences;
      issues.push(...page.nodes.filter((issue) => isThisRepository(issue.repository?.nameWithOwner)).map((issue) => issue.number));
      ({ hasNextPage: more, endCursor: after } = page.pageInfo);
    }
  } catch (error) {
    core.info(`#${number}: could not read the issues it closes (${error.status ?? error.message}); its text still counts.`);
  }
  return issues;
}

/**
 * Marks the issues a push to main finishes live and closes them: every issue a commit or its merged pull request
 * says it fixes, closes or resolves, and every issue GitHub closes with that pull request. An issue named only by a
 * plain "(#N)" in a commit title counts once work on it has begun. An issue the push does only part of stays open.
 */
export async function markIssuesLive({ github, context, core }) {
  const { owner, repo } = context.repo;
  const isThisRepository = (fullName) => fullName?.toLowerCase() === `${owner}/${repo}`.toLowerCase();
  const closedByPullRequest = new Map();
  const finished = new Map();
  const onlyPart = new Set();
  const unread = new Set();
  for (const commit of context.payload.commits ?? []) {
    const message = commit.message ?? '';
    const pullRequests = commit.id
      ? await mergedPullRequests({ github, owner, repo, sha: commit.id, core, isThisRepository })
      : [];
    const text = [message, ...(pullRequests ?? []).map((pr) => `${pr.title ?? ''}\n\n${pr.body ?? ''}`)].join('\n\n');
    const refs = issueRefsIn(text);
    const said = new Set(numbersIn(text, FINISHES));
    for (const { number } of pullRequests ?? []) {
      if (!closedByPullRequest.has(number)) {
        closedByPullRequest.set(number, await issuesClosedBy({ github, owner, repo, number, core, isThisRepository }));
      }
      closedByPullRequest.get(number).forEach((issue) => said.add(issue));
    }
    for (const number of new Set([...refs.finished, ...said])) {
      if (said.has(number)) finished.set(number, true);
      else if (pullRequests === null) unread.add(number);
      else finished.set(number, finished.get(number) ?? false);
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
    core.info('No pushed commit or merged pull request finishes an issue; nothing to do.');
    return;
  }

  for (const [number, said] of finished) {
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
    const earlierStages = labels.filter((label) => STAGES.has(label));
    const closed = issue.state === 'closed' && issue.state_reason === 'completed';
    if (labels.includes(LIVE) && earlierStages.length === 0 && closed) {
      core.info(`#${number}: already live.`);
      continue;
    }
    if (!said && !labels.some((label) => WORK_BEGUN.has(label))) {
      core.info(`#${number}: only a commit title names it, and its status does not say work on it began; leaving it untouched.`);
      continue;
    }
    if (!labels.includes(LIVE)) {
      await github.rest.issues.addLabels({ owner, repo, issue_number: number, labels: [LIVE] });
    }
    for (const name of earlierStages) {
      await github.rest.issues.removeLabel({ owner, repo, issue_number: number, name });
    }
    if (!closed) {
      await github.rest.issues.update({ owner, repo, issue_number: number, state: 'closed', state_reason: 'completed' });
    }
    core.info(`#${number}: marked LIVE and closed.`);
  }
}
