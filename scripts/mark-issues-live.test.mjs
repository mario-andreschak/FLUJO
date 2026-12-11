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

test('a push closes the issues it finishes and leaves the others open', async () => {
  const issues = {
    1704: { labels: [{ name: 'status: IN WORK' }, { name: 'chat' }] },
    1706: { labels: [{ name: 'status: IN WORK' }] },
    1711: { labels: [], pull_request: {} },
    1800: { labels: ['status: PLANNED'] },
  };
  const calls = [];
  const github = {
    rest: {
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
  const context = {
    repo: { owner: 'owner', repo: 'repo' },
    payload: {
      commits: [
        { message: 'Helpers from a prompt (part of #1706) (#1711)' },
        { message: 'Nightly check catches up (#1704) (#1705)\n\nFixes #1704' },
        { message: 'Planned work starts (#1800)' },
      ],
    },
  };
  const info = [];

  await markIssuesLive({ github, context, core: { info: (line) => info.push(line) } });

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
