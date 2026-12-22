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
/** Someone decided that no change finishes this issue. A pull request that names it does not overrule that. */
const ENDED_WITHOUT_A_FIX = new Set(['duplicate', 'not_planned']);

const CLOSING_WORD = /\b(fix(?:e[sd])?|close[sd]?|resolve[sd]?):?\s+#(\d+)\b(['’]s\b)?/gi;
const OPENS_A_LINE = /^(?: {0,3}|\s*(?:[-*+]|#{1,6}|\d+[.)]) +)(?:also )?[*_]*$/i;
const OPENS_A_SENTENCE = /(?:[.!?:;,([] *| [-–—] |\bthis (?:(?:PR|pull request|change|commit) )?(?:(?:should|will) )?)(?:also )?[*_]*$/i;
const CONTINUES_A_LIST = /^[*_]*[\s,;&]*(?:and )?(?:also )?[*_]*$/i;
const ENDS_A_CLAUSE = /^[*_]*\s*(?:$|[.,:;()]|and\b)/;
const ONLY_PART = /\b(?:refs?|part of):?\s+#(\d+)\b/gi;
const STEP_TITLE = /\(([^()]*\b(?:plan PRs?|steps?|parts?)\b[^()]*)\)/gi;
const ANY_NUMBER = /(?<!\w)#(\d+)\b/g;
const ISSUE_ELSEWHERE = /(?<![\w.-])(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+)(?:#|\/issues\/)(\d+)\b/gi;

const HIDDEN_COMMENT = /<!--[\s\S]*?-->|^ {0,3}<!--[\s\S]*/;
const CODE_BLOCK = /^[^\S\n]*(`{3,}|~{3,})[\s\S]*?(?:^[^\S\n]*\1[`~]*[^\S\n]*$|(?![\s\S]))/;
const CODE_IN_A_LINE = /(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\2(?!`)/;
const HIDDEN_OR_CODE = new RegExp([HIDDEN_COMMENT, CODE_BLOCK, CODE_IN_A_LINE].map(({ source }) => source).join('|'), 'gm');

const numbersIn = (text, pattern) => [...text.matchAll(pattern)].map((match) => Number(match[1]));

/** The text as a reader of the page sees it: without hidden comments, and with code reduced to a placeholder. */
const visibleText = (text) => (text ?? '')
  .replace(/\r\n/g, '\n')
  .replace(HIDDEN_OR_CODE, (hidden) => (hidden.trimStart().startsWith('<!--') ? ' ' : '[code]'));

/** The lines of a text, with a sentence that is wrapped over several lines put back on one. */
function unwrappedLines(text) {
  const lines = [];
  for (const line of text.split('\n')) {
    if (lines.at(-1)?.trim() && /^\s*[a-z]/.test(line)) lines.push(`${lines.pop()} ${line.trim()}`);
    else lines.push(line);
  }
  return lines;
}

/**
 * The issues a text closes, and the ones it uses a closing word for only in passing ("the push closed #1701 too
 * early", "this does not close #568", "fixes #12's test"). A closing word closes an issue when it opens a line, a
 * sentence or a bracket, follows "this" or "this pull request", or continues such a list ("Fixes #1, fixes #2"). In
 * the past tense it tells a story more often, so there it has to be all its line says.
 */
function closingWordsIn(text) {
  const closing = new Set();
  const passing = new Set();
  for (const line of unwrappedLines(text)) {
    let listEnd = null;
    for (const match of line.matchAll(CLOSING_WORD)) {
      const [phrase, word, number, possessive] = match;
      const before = line.slice(0, match.index);
      const after = line.slice(match.index + phrase.length);
      const opens = /d$/i.test(word)
        ? OPENS_A_LINE.test(before) && ENDS_A_CLAUSE.test(after)
        : OPENS_A_LINE.test(before) || OPENS_A_SENTENCE.test(before);
      const closes = !possessive && (opens || (listEnd !== null && CONTINUES_A_LIST.test(line.slice(listEnd, match.index))));
      (closes ? closing : passing).add(Number(number));
      listEnd = closes ? match.index + phrase.length : null;
    }
  }
  return { closing, passing: new Set([...passing].filter((number) => !closing.has(number))) };
}

/**
 * The issue numbers a commit message (followed by the text of its pull request) names, split into the ones it
 * finishes and the ones it only does part of. "Fixes #N", "Closes #N" or "Resolves #N" as `closingWordsIn` reads it
 * always finishes #N. A plain "#N" in the heading finishes #N unless the text says "Refs #N" or "part of #N", or the
 * heading says "(#N plan PR 3)" or "(#N step 2)". A plain "#N" anywhere else only mentions #N.
 */
export function issueRefsIn(message) {
  const text = visibleText(message);
  const heading = text.split('\n', 1)[0];
  const { closing } = closingWordsIn(text);
  const inPassing = closingWordsIn(heading).passing;
  const onlyPart = new Set([
    ...numbersIn(text, ONLY_PART),
    ...[...heading.matchAll(STEP_TITLE)].flatMap(([, inside]) => numbersIn(inside, ANY_NUMBER)),
  ]);
  const inHeading = numbersIn(heading, ANY_NUMBER).filter((number) => closing.has(number) || !inPassing.has(number));
  const named = [...new Set([...inHeading, ...closing])];
  const isPart = (number) => onlyPart.has(number) && !closing.has(number);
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

const CLOSING_ISSUES = `query($owner: String!, $repo: String!, $number: Int!, $linkedByHand: Boolean!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: 100, after: $after, userLinkedOnly: $linkedByHand) {
        nodes { number repository { nameWithOwner } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

async function closingIssues({ github, owner, repo, number, linkedByHand, isThisRepository }) {
  const issues = [];
  for (let after = null, more = true; more;) {
    const { repository } = await github.graphql(CLOSING_ISSUES, { owner, repo, number, linkedByHand, after });
    const page = repository.pullRequest.closingIssuesReferences;
    issues.push(...page.nodes.filter((issue) => isThisRepository(issue.repository?.nameWithOwner)).map((issue) => issue.number));
    ({ hasNextPage: more, endCursor: after } = page.pageInfo);
  }
  return issues;
}

/**
 * The issues of this repository GitHub closes when the pull request merges. One linked to it by hand always counts.
 * GitHub also lists an issue for a closing word in the middle of a story ("the push closed #1701 too early") and next
 * to a "Refs #1701", so an issue its text names only like that does not count.
 */
async function issuesClosedBy({ github, owner, repo, number, text, core, isThisRepository }) {
  try {
    const listed = await closingIssues({ github, owner, repo, number, linkedByHand: false, isThisRepository });
    if (listed.length === 0) return [];
    const linkedByHand = new Set(await closingIssues({ github, owner, repo, number, linkedByHand: true, isThisRepository }));
    const { closing, passing } = closingWordsIn(text);
    const notFinished = new Set([...passing, ...numbersIn(text, ONLY_PART)].filter((issue) => !closing.has(issue)));
    return listed.filter((issue) => {
      const counts = linkedByHand.has(issue) || !notFinished.has(issue);
      if (!counts) core.info(`#${issue}: GitHub closes it with #${number}, whose text does not say it finishes it; not marking it live for that.`);
      return counts;
    });
  } catch (error) {
    core.info(`#${number}: could not read the issues it closes (${error.status ?? error.message}); its text still counts.`);
    return [];
  }
}

/**
 * Marks the issues a push to main finishes live and closes them: every issue a commit or its merged pull request
 * says it fixes, closes or resolves, and every issue GitHub closes with that pull request. An issue named only by a
 * plain "(#N)" in a commit title counts once work on it has begun. An issue the push does only part of stays open.
 */
export async function markIssuesLive({ github, context, core }) {
  const { owner, repo } = context.repo;
  const isThisRepository = (fullName) => fullName?.toLowerCase() === `${owner}/${repo}`.toLowerCase();
  const read = (text) => visibleText(text)
    .replace(ISSUE_ELSEWHERE, (link, repository, number) => (isThisRepository(repository) ? `#${number}` : link));
  const closedByPullRequest = new Map();
  const finished = new Map();
  const onlyPart = new Set();
  const unread = new Set();
  for (const commit of context.payload.commits ?? []) {
    const pullRequests = commit.id
      ? await mergedPullRequests({ github, owner, repo, sha: commit.id, core, isThisRepository })
      : [];
    const descriptions = (pullRequests ?? []).map((pr) => ({ number: pr.number, text: `${read(pr.title)}\n\n${read(pr.body)}` }));
    const text = [read(commit.message), ...descriptions.map((description) => description.text)].join('\n\n');
    const refs = issueRefsIn(text);
    const said = new Set(closingWordsIn(text).closing);
    for (const { number, text: description } of descriptions) {
      if (!closedByPullRequest.has(number)) {
        closedByPullRequest.set(number, await issuesClosedBy({ github, owner, repo, number, text: description, core, isThisRepository }));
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
    if (issue.state === 'closed' && ENDED_WITHOUT_A_FIX.has(issue.state_reason)) {
      core.info(`#${number}: closed as ${issue.state_reason.replace('_', ' ')}; leaving it as it is.`);
      continue;
    }
    const labels = issue.labels.map((label) => (typeof label === 'string' ? label : label.name));
    const earlierStages = labels.filter((label) => STAGES.has(label));
    const closed = issue.state === 'closed';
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
