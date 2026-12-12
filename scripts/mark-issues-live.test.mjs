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

test('only issues named in the heading count', () => {
  assert.deepEqual(issueRefsIn('Tidy the docs\n\nFixes #12'), { finished: [], onlyPart: [] });
  assert.deepEqual(issueRefsIn(''), { finished: [], onlyPart: [] });
});

function fakeGitHub(issues, pullRequestsBySha = {}) {
  const calls = [];
  const github = {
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
      d4: [{
        merged_at: '2026-12-12T02:27:00Z',
        title: 'Crash test runs on the seeded Anthropic entry with Claude Haiku 5.5 (#1701)',
        body: 'The crash test can run on the Anthropic route.\n\nRefs #1701',
      }],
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
    { e5: [{ merged_at: '2026-12-12T04:00:00Z', title: 'Last step (#1701 plan PR 13)', body: 'Fixes #1701' }] },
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
    { f6: [{ merged_at: null, title: 'Draft that contains the commit', body: 'Refs #1704' }] },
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
