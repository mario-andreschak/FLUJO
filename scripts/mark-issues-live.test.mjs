import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { issueRefsIn, markIssuesLive } from './mark-issues-live.mjs';

/** The real title, description, commits and GitHub's list of closed issues of pull requests merged in this repository. */
const MERGED = JSON.parse(readFileSync(new URL('./fixtures/merged-pull-requests.json', import.meta.url), 'utf8'));
const PULL_REQUEST_TEMPLATE = readFileSync(new URL('../.github/pull_request_template.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('a step title or a Refs line leaves the issue open', () => {
  assert.deepEqual(
    issueRefsIn('Helpers from a prompt; background children wait for a free place (part of #1706) (#1711)'),
    { finished: [1711], onlyPart: [1706] },
  );
  assert.deepEqual(
    issueRefsIn('Problem reports on screen in automation run history (#1701 plan PR 9) (#1720)'),
    { finished: [1720], onlyPart: [1701] },
  );
  assert.deepEqual(
    issueRefsIn('Only real tools named, plain sub-agent texts (#1701 plan PR 10, part 2) (#1715)'),
    { finished: [1715], onlyPart: [1701] },
  );
  assert.deepEqual(
    issueRefsIn('Light guidance text gets its own size ceilings (#1701) (#1727)\n\nCeilings per level.\n\nRefs #1701'),
    { finished: [1727], onlyPart: [1701] },
  );
  assert.deepEqual(issueRefsIn('Retry a busy provider, part of #1500'), { finished: [], onlyPart: [1500] });
});

test('a plain reference or a Fixes line finishes the issue', () => {
  assert.deepEqual(
    issueRefsIn('A push to main starts the nightly full check when GitHub skips its schedule (#1704) (#1705)'),
    { finished: [1704, 1705], onlyPart: [] },
  );
  assert.deepEqual(
    issueRefsIn('Siblings message each other (part of #1706) (#1740)\n\nFixes #1706'),
    { finished: [1706, 1740], onlyPart: [] },
  );
});

test('a Fixes line below the heading finishes the issue, a plain number there only mentions it (#1991)', () => {
  assert.deepEqual(issueRefsIn('Tidy the docs\n\nFixes #12'), { finished: [12], onlyPart: [] });
  assert.deepEqual(issueRefsIn('Tidy the docs\n\nCloses #12\nResolved #13'), { finished: [12, 13], onlyPart: [] });
  assert.deepEqual(issueRefsIn('Tidy the docs\n\nThe same slip as #12, see #13.'), { finished: [], onlyPart: [] });
  assert.deepEqual(issueRefsIn('Tidy the docs\n\nFixes other/repo#12'), { finished: [], onlyPart: [] });
  assert.deepEqual(issueRefsIn(''), { finished: [], onlyPart: [] });
});

test('a closing word counts where it says what this change does, not where it tells a story', () => {
  const finishedBy = (text) => issueRefsIn(`Tidy the docs\n\n${text}`).finished;
  for (const text of [
    'Fixes #12', 'fixes: #12', '- Closes #12', '  * **Resolves #12**', '1. Fix #12', 'Fixed #12', 'Closed #12.', 'Also fixes #12.',
    'Part of #7. Fixes #12.', 'The page opens again (fixes #12).', 'Retry a busy provider, fixes #12',
    'This fixes #12', 'I think this should fix #12', 'This pull request also closes #12', 'It opens again.\nfixes #12',
  ]) {
    assert.deepEqual(finishedBy(text), [12], text);
  }
  assert.deepEqual(finishedBy('Fixes #12, fixes #13 and closes #14.'), [12, 13, 14]);
  assert.deepEqual(finishedBy('Fixes #12\r\nFixes #13\r\n'), [12, 13]);
  for (const text of [
    'The push to main closed #12 at 01:49 UTC.', 'It ran twice, so the push\nclosed #12 at 01:49 UTC on Dec 12.',
    '- The push\n  closed #12.', 'When they pass, the report\ncloses #12 by itself.', 'Closed #12 at 01:49 UTC while it was still being built.',
    'This does not fix #12.', 'This does not claim to be complete or close #12/#13.', "Also fixes #12's test.",
    'When they pass, the report closes #12.', '> Fixes #12',
  ]) {
    assert.deepEqual(finishedBy(text), [], text);
  }
  assert.deepEqual(issueRefsIn('Reopen what the push closed #12 for (#13)'), { finished: [13], onlyPart: [] });
});

test('a closing word in a hidden comment or in code does not count, one after it does', () => {
  const finishedBy = (text) => issueRefsIn(`Tidy the docs\n\n${text}`).finished;
  for (const text of [
    '<!-- Fixes #12 -->', '<!--\nFixes #12\n\nFixes #13\n-->', '<!-- never closed\n\nFixes #12',
    'Write `Fixes #12` in the description.', '`Fixes #12`', '``Fixes `#12` ``', '```\nFixes #12\n\nFixes #13\n```',
    '- An example:\n  ~~~text\n  Fixes #12\n\n  Fixes #13\n  ~~~', '```\nFixes #12', '    Fixes #12',
    'The command `gh issue` closes #12 by hand.', '`markIssuesLive` closes #12 by itself.',
  ]) {
    assert.deepEqual(finishedBy(text), [], text);
  }
  for (const text of [
    '<!-- Fixes #13 -->\nFixes #12', '<!-- one --> Fixes #12 <!-- two -->', '`Fixes #13`\n\nFixes #12',
    '```\nFixes #13\n```\nFixes #12', "A lone ` stays a character.\n\nFixes #12\n\nAnother ` too.",
  ]) {
    assert.deepEqual(finishedBy(text), [12], text);
  }
});

const THIS_REPOSITORY = { repo: { full_name: 'owner/repo' } };
const merged = (fields) => ({ merged_at: '2026-12-22T13:48:26Z', base: THIS_REPOSITORY, ...fields });
const closes = (...numbers) => [numbers.map((number) => ({ number, repository: { nameWithOwner: 'owner/repo' } }))];
const linkedByHand = (...numbers) => closes(...numbers).map((page) => page.map((issue) => ({ ...issue, byHand: true })));

function fakeGitHub(issues, pullRequestsBySha = {}, closingPagesByPullRequest = {}) {
  const calls = [];
  const github = {
    graphql: async (query, { number, linkedByHand: onlyLinkedByHand, after }) => {
      const listed = closingPagesByPullRequest[number] ?? [[]];
      if (listed instanceof Error) throw listed;
      const pages = listed.map((page) => page.filter((issue) => issue.byHand || !onlyLinkedByHand));
      const index = after === null ? 0 : Number(after);
      const hasNextPage = index + 1 < pages.length;
      const closingIssuesReferences = { nodes: pages[index], pageInfo: { hasNextPage, endCursor: hasNextPage ? String(index + 1) : null } };
      return { repository: { pullRequest: { closingIssuesReferences } } };
    },
    rest: {
      repos: {
        listPullRequestsAssociatedWithCommit: async ({ commit_sha }) => {
          const pullRequests = pullRequestsBySha[commit_sha] ?? [];
          if (pullRequests instanceof Error) throw pullRequests;
          return { data: pullRequests };
        },
      },
      issues: {
        get: async ({ issue_number }) => {
          calls.push(['get', issue_number]);
          if (!issues[issue_number]) throw Object.assign(new Error('Not Found'), { status: 404 });
          return { data: issues[issue_number] };
        },
        addLabels: async ({ issue_number, labels }) => calls.push(['addLabels', issue_number, labels]),
        removeLabel: async ({ issue_number, name }) => calls.push(['removeLabel', issue_number, name]),
        update: async ({ issue_number, state, state_reason }) => {
          assert.equal(state_reason, 'completed');
          calls.push(['update', issue_number, state]);
        },
      },
    },
  };
  return { github, calls };
}

async function push(github, commits) {
  const info = [];
  const context = { repo: { owner: 'owner', repo: 'repo' }, payload: { commits } };
  await markIssuesLive({ github, context, core: { info: (line) => info.push(line) } });
  return info;
}

/** Replays the push that brought a real merged pull request to main, with the issues as given. */
async function replay(number, issues) {
  const { title, body, commits, closes: closed } = MERGED[number];
  const pullRequest = merged({ number, title, body });
  const { github, calls } = fakeGitHub(
    { [number]: { labels: [], pull_request: {} }, ...issues },
    Object.fromEntries(commits.map(({ id }) => [id, [pullRequest]])),
    { [number]: closes(...closed) },
  );
  const info = await push(github, commits);
  return { info, calls, writes: calls.filter(([call]) => call !== 'get') };
}

test('a push closes the issues it finishes and leaves the others open', async () => {
  const { github, calls } = fakeGitHub({
    1704: { labels: [{ name: 'status: IN WORK' }, { name: 'chat' }] },
    1706: { labels: [{ name: 'status: IN WORK' }] },
    1711: { labels: [], pull_request: {} },
    1800: { labels: ['status: PLANNED'] },
  });

  const info = await push(github, [
    { id: 'a1', message: 'Helpers from a prompt (part of #1706) (#1711)' },
    { id: 'b2', message: 'Nightly check catches up (#1704) (#1705)\n\nFixes #1704' },
    { id: 'c3', message: 'Planned work starts (#1800)' },
  ]);

  assert.deepEqual(calls, [
    ['get', 1711],
    ['get', 1704],
    ['addLabels', 1704, ['status: LIVE']],
    ['removeLabel', 1704, 'status: IN WORK'],
    ['update', 1704, 'closed'],
    ['get', 1705],
    ['get', 1800],
  ]);
  assert.ok(info.includes('#1706: only part of it landed; leaving it open.'));
});

test('a Refs line in the merged pull request leaves the issue open, though the squash commit has only the title', async () => {
  const { github, calls } = fakeGitHub(
    { 1701: { labels: [{ name: 'status: IN WORK' }] }, 1739: { labels: [], pull_request: {} } },
    {
      d4: [merged({
        number: 1739,
        merged_at: '2026-12-12T02:27:00Z',
        title: 'Crash test runs on the seeded Anthropic entry with Claude Haiku 5.5 (#1701)',
        body: 'The crash test can run on the Anthropic route.\n\nRefs #1701',
      })],
    },
  );

  const info = await push(github, [
    { id: 'd4', message: 'Crash test runs on the seeded Anthropic entry with Claude Haiku 5.5 (#1701) (#1739)' },
  ]);

  assert.deepEqual(calls, [['get', 1739]]);
  assert.ok(info.includes('#1701: only part of it landed; leaving it open.'));
});

test('a Fixes line in the merged pull request finishes the issue its title names', async () => {
  const { github, calls } = fakeGitHub(
    { 1701: { labels: [{ name: 'status: IN WORK' }] } },
    { e5: [merged({ number: 1750, title: 'Last step (#1701 plan PR 13)', body: 'Fixes #1701' })] },
  );

  await push(github, [{ id: 'e5', message: 'Last step (#1701 plan PR 13) (#1750)' }]);

  assert.deepEqual(calls.filter(([, number]) => number === 1701), [
    ['get', 1701],
    ['addLabels', 1701, ['status: LIVE']],
    ['removeLabel', 1701, 'status: IN WORK'],
    ['update', 1701, 'closed'],
  ]);
});

test('a pull request that is not merged does not count', async () => {
  const { github, calls } = fakeGitHub(
    { 1704: { labels: [{ name: 'status: IN WORK' }] } },
    { f6: [merged({ number: 1760, merged_at: null, title: 'Draft that contains the commit', body: 'Refs #1704' })] },
  );

  await push(github, [{ id: 'f6', message: 'Nightly check catches up (#1704)' }]);

  assert.deepEqual(calls.at(-1), ['update', 1704, 'closed']);
});

test('when the pull request cannot be read, only a Fixes line in the commit closes an issue', async () => {
  const { github, calls } = fakeGitHub(
    { 1704: { labels: [{ name: 'status: IN WORK' }] }, 1705: { labels: [{ name: 'status: IN WORK' }] } },
    { g7: Object.assign(new Error('Resource not accessible by integration'), { status: 403 }) },
  );

  const info = await push(github, [{ id: 'g7', message: 'Nightly check catches up (#1704) (#1705)\n\nFixes #1704' }]);

  assert.deepEqual(calls.map(([call, number]) => `${call} ${number}`), [
    'get 1704', 'addLabels 1704', 'removeLabel 1704', 'update 1704',
  ]);
  assert.ok(info.includes('g7: could not read its pull request (403).'));
  assert.ok(info.includes('#1705: its pull request could not be read; leaving it open.'));
});

test('#1991: issues the merged pull request fixes in its description go live, also from "status: TEST SUCCESS"', async () => {
  const doneEarlier = {
    labels: [{ name: 'classification: BUG' }, { name: 'release-sweep' }, { name: 'status: TEST SUCCESS' }],
    state: 'closed',
    state_reason: 'completed',
  };
  const { info, calls } = await replay(1991, { 1936: doneEarlier, 1937: doneEarlier });

  assert.equal(MERGED[1991].commits.length, 7);
  assert.deepEqual(calls, [
    ['get', 1936],
    ['addLabels', 1936, ['status: LIVE']],
    ['removeLabel', 1936, 'status: TEST SUCCESS'],
    ['get', 1937],
    ['addLabels', 1937, ['status: LIVE']],
    ['removeLabel', 1937, 'status: TEST SUCCESS'],
    ['get', 1991],
  ]);
  assert.ok(!info.some((line) => line.includes('only part of it landed')), 'the Refs line of one commit does not outweigh the Fixes line of its pull request');
});

test('#1746: a story about a closed issue does not outweigh "Refs", though GitHub lists the issue as closed', async () => {
  const { info, writes } = await replay(1746, { 1701: { labels: [{ name: 'status: IN WORK' }], state: 'open' } });

  assert.deepEqual(writes, []);
  assert.ok(info.includes('#1701: GitHub closes it with #1746, whose text does not say it finishes it; not marking it live for that.'));
});

test('#1288 and #995: a pull request that says it does not close an issue never marks it, also in a stack', async () => {
  const inWork = { labels: [{ name: 'status: IN WORK' }], state: 'open' };

  assert.deepEqual((await replay(1288, { 505: inWork })).writes, []);
  assert.deepEqual((await replay(995, { 568: inWork, 700: inWork })).writes, []);
});

test('#1489: the hidden hint of the pull request template never marks the issue it uses as an example', async () => {
  const open = { labels: [{ name: 'status: PLANNED' }], state: 'open' };
  assert.deepEqual((await replay(1489, { 123: open })).writes, []);

  assert.match(PULL_REQUEST_TEMPLATE, /<!-- "Fixes #123"/);
  const { github, calls } = fakeGitHub(
    { 12: open, 123: open },
    { p1: [merged({ number: 1500, title: 'From the web form', body: PULL_REQUEST_TEMPLATE.replace('Fixes #\n', 'Fixes #12\n').replace(/\n/g, '\r\n') })] },
  );
  await push(github, [{ id: 'p1', message: 'Merge pull request #1500 from owner/web' }]);
  assert.deepEqual([...new Set(calls.map(([, number]) => number))], [1500, 12]);
});

test('an issue somebody closed as a duplicate or as not planned stays as it is', async () => {
  const closedAs = (state_reason) => ({ labels: [{ name: 'status: PLANNED' }], state: 'closed', state_reason });
  const { github, calls } = fakeGitHub({ 20: closedAs('duplicate'), 21: closedAs('not_planned'), 22: closedAs(null) });

  const info = await push(github, [{ id: 'q2', message: 'Retry a busy provider\n\nFixes #20\nFixes #21\nFixes #22' }]);

  assert.deepEqual(calls.filter(([call]) => call !== 'get'), [
    ['addLabels', 22, ['status: LIVE']],
    ['removeLabel', 22, 'status: PLANNED'],
  ]);
  assert.ok(info.includes('#20: closed as duplicate; leaving it as it is.'));
  assert.ok(info.includes('#21: closed as not planned; leaving it as it is.'));
});

test('an issue that is still open is closed, and an issue with no stage label is marked live too', async () => {
  const { github, calls } = fakeGitHub(
    {
      1936: { labels: [{ name: 'status: TEST SUCCESS' }], state: 'open', state_reason: null },
      1937: { labels: [{ name: 'classification: BUG' }], state: 'open', state_reason: null },
    },
    { h8: [merged({ number: 1991, title: 'Fleet opens without a key store', body: 'Fixes #1936\nCloses #1937' })] },
  );

  await push(github, [{ id: 'h8', message: 'Merge pull request #1991 from owner/fix' }]);

  assert.deepEqual(calls.filter(([call]) => call !== 'get'), [
    ['addLabels', 1936, ['status: LIVE']],
    ['removeLabel', 1936, 'status: TEST SUCCESS'],
    ['update', 1936, 'closed'],
    ['addLabels', 1937, ['status: LIVE']],
    ['update', 1937, 'closed'],
  ]);
});

test('going live replaces every earlier stage and keeps what can still be true of a live issue', async () => {
  const labels = [
    'status: IN PLANNING', 'status: PLANNED', 'status: IN WORK', 'status: TESTING', 'status: LOCAL COMMIT',
    'status: TEST SUCCESS', 'status: TEST FAIL', 'status: AWAITING TEST', 'status: MANUAL TESTING REQUIRED',
    'status: BLOCKED', 'classification: BUG',
  ].map((name) => ({ name }));
  const { github, calls } = fakeGitHub({ 1500: { labels } });

  await push(github, [{ id: 'i9', message: 'Retry a busy provider\n\nResolves #1500' }]);

  assert.deepEqual(calls.filter(([call]) => call === 'removeLabel').map(([, , name]) => name), [
    'status: IN PLANNING', 'status: PLANNED', 'status: IN WORK', 'status: TESTING', 'status: LOCAL COMMIT',
    'status: TEST SUCCESS', 'status: TEST FAIL',
  ]);
  assert.deepEqual(calls.at(-1), ['update', 1500, 'closed']);
});

test('a plain title number finishes an issue whose test passed, but not one whose work has not begun', async () => {
  const { github, calls } = fakeGitHub({
    1704: { labels: [{ name: 'status: TEST SUCCESS' }] },
    1800: { labels: [{ name: 'status: PLANNED' }] },
    1801: { labels: [] },
  });

  const info = await push(github, [{ id: 'j1', message: 'Nightly check catches up (#1704) (#1800) (#1801)' }]);

  assert.deepEqual(calls, [
    ['get', 1704],
    ['addLabels', 1704, ['status: LIVE']],
    ['removeLabel', 1704, 'status: TEST SUCCESS'],
    ['update', 1704, 'closed'],
    ['get', 1800],
    ['get', 1801],
  ]);
  assert.ok(info.includes('#1801: only a commit title names it, and its status does not say work on it began; leaving it untouched.'));
});

test('an issue GitHub closes with the pull request goes live though no text says Fixes, across every page', async () => {
  const { github, calls } = fakeGitHub(
    { 1900: { labels: [{ name: 'status: IN WORK' }] }, 1901: { labels: [{ name: 'status: PLANNED' }] } },
    { k2: [merged({ number: 1950, title: 'Linked by hand in the sidebar', body: 'Refs #1900' })] },
    { 1950: [...linkedByHand(1900), ...linkedByHand(1901)] },
  );

  await push(github, [{ id: 'k2', message: 'Merge pull request #1950 from owner/linked' }]);

  assert.deepEqual(calls.filter(([call]) => call !== 'get'), [
    ['addLabels', 1900, ['status: LIVE']],
    ['removeLabel', 1900, 'status: IN WORK'],
    ['update', 1900, 'closed'],
    ['addLabels', 1901, ['status: LIVE']],
    ['removeLabel', 1901, 'status: PLANNED'],
    ['update', 1901, 'closed'],
  ]);
});

test('every way GitHub lets a pull request name an issue of this repository counts', async () => {
  const inWork = { labels: [{ name: 'status: IN WORK' }], state: 'open' };
  const { github, calls } = fakeGitHub(
    { 12: inWork, 13: inWork, 14: inWork, 15: inWork },
    {
      r3: [merged({
        number: 1951,
        title: 'Links instead of numbers',
        body: 'Closes https://github.com/Owner/repo/issues/12\nFixes owner/repo#13\nCloses GH-14\nFixes other/repo#15\n'
          + 'Closes https://github.com/other/repo/issues/15',
      })],
    },
    { 1951: closes(14) },
  );

  await push(github, [{ id: 'r3', message: 'Port what other/repo#15 did\n\nSee other/repo#15.' }]);

  assert.deepEqual(calls.filter(([call]) => call === 'update').map(([, number]) => number), [12, 13, 14]);
});

test('when GitHub cannot say which issues a pull request closes, its Fixes line still counts', async () => {
  const { github, calls } = fakeGitHub(
    { 1936: { labels: [{ name: 'status: TEST SUCCESS' }] } },
    { l3: [merged({ number: 1991, title: 'Fleet opens without a key store', body: 'Fixes #1936' })] },
    { 1991: Object.assign(new Error('Something went wrong while executing your query.'), { status: 502 }) },
  );

  const info = await push(github, [{ id: 'l3', message: 'Merge pull request #1991 from owner/fix' }]);

  assert.deepEqual(calls.at(-1), ['update', 1936, 'closed']);
  assert.ok(info.includes('#1991: could not read the issues it closes (502); its text still counts.'));
});

test('another repository, a passing mention, a Refs line or a part-of line never marks an issue', async () => {
  const inWork = { labels: [{ name: 'status: IN WORK' }] };
  const { github, calls } = fakeGitHub(
    { 12: inWork, 13: inWork, 14: inWork, 15: inWork, 16: inWork, 1960: { labels: [], pull_request: {} } },
    {
      m4: [
        merged({ number: 12, base: { repo: { full_name: 'someone/fork' } }, title: 'Fork work', body: 'Fixes #12' }),
        merged({ number: 1960, title: 'Same slip as #13', body: 'Like #14 before it.\n\nRefs #15\nPart of #16' }),
      ],
    },
    {
      12: closes(12),
      1960: [[{ number: 14, repository: { nameWithOwner: 'someone/fork' } }]],
    },
  );

  await push(github, [{ id: 'm4', message: 'Merge pull request #1960 from owner/branch' }]);

  assert.deepEqual(calls, [['get', 1960]]);
});

test('an issue that is already live and closed is left as it is', async () => {
  const live = { labels: [{ name: 'status: LIVE' }], state: 'closed', state_reason: 'completed' };
  const { github, calls } = fakeGitHub({ 1704: live, 1975: live });

  const info = await push(github, [{ id: 'n5', message: 'Follow-up (#1975)\n\nFixes #1704' }]);

  assert.deepEqual(calls, [['get', 1975], ['get', 1704]]);
  assert.ok(info.includes('#1704: already live.'));
  assert.ok(info.includes('#1975: already live.'));
});
