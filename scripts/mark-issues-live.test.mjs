import assert from 'node:assert/strict';
import { test } from 'node:test';

import { issueRefsIn, markIssuesLive } from './mark-issues-live.mjs';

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

const THIS_REPOSITORY = { repo: { full_name: 'owner/repo' } };
const merged = (fields) => ({ merged_at: '2026-12-22T13:48:26Z', base: THIS_REPOSITORY, ...fields });
const closes = (...numbers) => [numbers.map((number) => ({ number, repository: { nameWithOwner: 'owner/repo' } }))];

function fakeGitHub(issues, pullRequestsBySha = {}, closingPagesByPullRequest = {}) {
  const calls = [];
  const github = {
    graphql: async (query, { number, after }) => {
      const pages = closingPagesByPullRequest[number] ?? [[]];
      if (pages instanceof Error) throw pages;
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
        update: async ({ issue_number, state }) => calls.push(['update', issue_number, state]),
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
  const description = 'Fleet works on a computer without a key store.\n\n'
    + 'Run for real against the published 3.51.2 image, it fails.\n\nFixes #1936\nFixes #1937\n';
  const pullRequest = merged({
    number: 1991,
    title: 'Fleet opens on a computer without a key store, says its keys have basic protection, and moves them to a key store by itself',
    body: description,
  });
  const doneEarlier = (number) => ({
    labels: [{ name: 'classification: BUG' }, { name: 'release-sweep' }, { name: 'status: TEST SUCCESS' }],
    state: 'closed',
    state_reason: 'completed',
    number,
  });
  const { github, calls } = fakeGitHub(
    { 1936: doneEarlier(1936), 1937: doneEarlier(1937), 1991: { labels: [], pull_request: {} } },
    { 'a1b2c3d4': [pullRequest], 'b2c3d4e5': [pullRequest], 'c3d4e5f6': [pullRequest], 'd4e5f6a7': [pullRequest], 'e5f6a7b8': [pullRequest] },
    { 1991: closes(1936, 1937) },
  );

  const info = await push(github, [
    { id: 'a1b2c3d4', message: 'Fleet: work on a computer without a key store, with basic protection it names and moves by itself\n\nFleet now uses basic protection.' },
    { id: 'b2c3d4e5', message: 'Feature map: the invite step checks what a fresh FLUJO shows\n\nRefs #1937' },
    { id: 'c3d4e5f6', message: "Merge remote-tracking branch 'origin/main' into fix/fleet-without-key-store" },
    { id: 'd4e5f6a7', message: 'Fleet waits for the protection its keys depend on and says plainly what basic protection means' },
    {
      id: 'e5f6a7b8',
      message: 'Merge pull request #1991 from mario-andreschak/fix/fleet-without-key-store\n\n'
        + 'Fleet opens on a computer without a key store, says its keys have basic protection, and moves them to a key store by itself',
    },
  ]);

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
    { 1950: [...closes(1900), ...closes(1901)] },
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
