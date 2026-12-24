import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import {
  FLAGGED_REQUIRED_FROM, REPOSITORY, RESPONSE_TARGETS, TRIAGE_DECISIONS, TRIAGE_FILE,
  collectFlaggedText, collectSecurityState, evaluateSecurityResponse, formatReport, main, parseTriage, textAt,
} from './security-response-check.mjs';

const NOW = Date.parse('2026-11-25T12:00:00Z');
const daysAgo = (days) => new Date(NOW - days * 86_400_000).toISOString();
const codeAlert = (number, severity, days, path = 'src/a.ts', rule = 'js/command-line-injection') => ({
  number, created_at: daysAgo(days), rule: { id: rule, security_severity_level: severity },
  most_recent_instance: { location: { path } },
});
const dependabotAlert = (number, severity, days, name = 'hono', ghsa = 'GHSA-aaaa-bbbb-cccc') => ({
  number, created_at: daysAgo(days), security_advisory: { severity, ghsa_id: ghsa }, dependency: { package: { name } },
});
const entry = (overrides = {}) => ({
  source: 'code-scanning', number: 1, rule: 'js/command-line-injection', location: 'src/a.ts',
  decision: 'false-positive', reason: 'A written reason that a reviewer can check against the code.',
  reviewed: '2026-11-20', revisitBy: '2027-05-01', ...overrides,
});
const triage = (...alerts) => ({ schemaVersion: 1, alerts });

test('response targets get stricter with severity and every decision expires', () => {
  assert.deepEqual(Object.keys(RESPONSE_TARGETS), ['critical', 'high', 'medium', 'low']);
  const fix = Object.values(RESPONSE_TARGETS).map(({ fix: days }) => days);
  assert.deepEqual(fix, [...fix].sort((a, b) => a - b));
  for (const { triage: first, fix: days } of Object.values(RESPONSE_TARGETS)) assert.ok(first < days);
  for (const days of Object.values(TRIAGE_DECISIONS)) assert.ok(days > 0 && days <= 180);
});

test('every open alert without a current reason fails, whatever its age and severity', () => {
  const result = evaluateSecurityResponse({
    now: NOW, privateReporting: true, triage: triage(),
    codeScanning: [codeAlert(1, 'critical', 8), codeAlert(2, 'high', 3), codeAlert(3, 'medium', 120)],
    dependabot: [dependabotAlert(4, 'high', 31)],
  });
  assert.deepEqual(result.rows.map(({ key, status }) => [key, status]), [
    ['dependabot#4', 'overdue'], ['code-scanning#1', 'overdue'], ['code-scanning#2', 'new'], ['code-scanning#3', 'overdue'],
  ]);
  assert.deepEqual(result.failures.map((failure) => failure.split(',')[0]),
    ['dependabot#4 (high', 'code-scanning#1 (critical', 'code-scanning#2 (high', 'code-scanning#3 (medium']);
});

test('a current written reason handles an alert; an expired or moved one sends it back to the queue', () => {
  const alerts = [codeAlert(1, 'high', 60), codeAlert(2, 'high', 60), codeAlert(3, 'high', 60, 'src/moved.ts')];
  const result = evaluateSecurityResponse({
    now: NOW, privateReporting: true, codeScanning: alerts,
    triage: triage(
      entry({ number: 1 }),
      entry({ number: 2, decision: 'fixed-pending-scan', reviewed: '2026-10-01', revisitBy: '2026-10-30' }),
      entry({ number: 3 }),
      entry({ number: 99 }),
    ),
  });
  assert.deepEqual(result.rows.map(({ number, status }) => [number, status]), [[1, 'triaged'], [2, 'overdue'], [3, 'overdue']]);
  assert.ok(result.rows[1].expiredOrMoved && result.rows[2].expiredOrMoved);
  assert.deepEqual(result.stale, ['code-scanning#99']);
  assert.equal(result.failures.length, 2);
  for (const failure of result.failures) assert.match(failure, /its written reason ran out or no longer fits/);
});

test('private vulnerability reporting must stay on', () => {
  const result = evaluateSecurityResponse({ now: NOW, privateReporting: false, triage: triage() });
  assert.match(result.failures[0], /Private vulnerability reporting is off/);
});

for (const [label, bad] of [
  ['missing reason', entry({ reason: 'fine' })],
  ['unknown decision', entry({ decision: 'ignore' })],
  ['permanent exception', entry({ reviewed: '2026-01-01', revisitBy: '2030-01-01' })],
  ['fix that never gets rescanned', entry({ decision: 'fixed-pending-scan', reviewed: '2026-11-01', revisitBy: '2027-01-30' })],
  ['missing location', entry({ location: '' })],
  ['unknown source', entry({ source: 'secret-scanning' })],
]) {
  test(`the triage file refuses a ${label}`, () => {
    assert.throws(() => parseTriage(triage(bad)));
  });
}

test('the triage file refuses duplicates and a wrong schema', () => {
  assert.throws(() => parseTriage(triage(entry(), entry())), /repeats/);
  assert.throws(() => parseTriage({ alerts: [] }), /schemaVersion/);
});

test('the committed triage file is valid and gives a reason for every listed alert', () => {
  const document = JSON.parse(readFileSync(TRIAGE_FILE, 'utf8'));
  const entries = parseTriage(document);
  assert.ok(entries.length > 0);
  for (const item of entries) assert.ok(item.reason.length >= 40, item.key);
});

test('live collection reads reporting status and every alert page without changing anything', async () => {
  const calls = [];
  const state = await collectSecurityState({ api: async (endpoint, paginate) => {
    calls.push([endpoint, Boolean(paginate)]);
    if (endpoint.endsWith('/private-vulnerability-reporting')) return '{"enabled":true}';
    if (endpoint.includes('/dependabot/')) return `${JSON.stringify(dependabotAlert(5, 'low', 1))}\n`;
    return `${JSON.stringify(codeAlert(6, 'medium', 1))}\n${JSON.stringify(codeAlert(7, 'low', 1))}\n`;
  } });
  assert.deepEqual(calls, [
    [`repos/${REPOSITORY}/private-vulnerability-reporting`, false],
    [`repos/${REPOSITORY}/dependabot/alerts?state=open&per_page=100`, true],
    [`repos/${REPOSITORY}/code-scanning/alerts?state=open&per_page=100`, true],
  ]);
  assert.equal(state.privateReporting, true);
  assert.deepEqual(state.codeScanning.map(({ number }) => number), [6, 7]);
  const report = formatReport(evaluateSecurityResponse({ now: NOW, triage: triage(), ...state }), NOW);
  assert.match(report, /Open alerts: 3 \(0 critical, 0 high, 1 medium, 2 low\)/);
});

test('the failure says what to do and links the alert', () => {
  const result = evaluateSecurityResponse({ now: NOW, privateReporting: true, triage: triage(),
    codeScanning: [codeAlert(6, 'medium', 1)], dependabot: [dependabotAlert(5, 'low', 0)] });
  const report = formatReport(result, NOW);
  assert.match(report, /dependabot#5 \(low, 0 days old\) has no written reason: https:\/\/github\.com\/mario-andreschak\/FLUJO\/security\/dependabot\/5/);
  assert.match(report, /code-scanning#6 \(medium, 1 day old\) has no written reason: https:\/\/github\.com\/mario-andreschak\/FLUJO\/security\/code-scanning\/6/);
  assert.match(report, /What to do:/);
  assert.match(report, /Fix it/);
  assert.match(report, /docs\/security\/alert-triage\.json/);
  const clean = formatReport(evaluateSecurityResponse({ now: NOW, privateReporting: true, triage: triage() }), NOW);
  assert.doesNotMatch(clean, /FAILED|What to do/);
});

test('a public log names an unfixed alert only by its number, never by its rule, file or code', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const result = evaluateSecurityResponse({
    now, privateReporting: true, triage: triage(flaggedEntry({ number: 507 })), flaggedText: { 507: 'answerHeaders(answer.headers)' },
    codeScanning: [flaggedAlert(507), codeAlert(6, 'high', 1, 'src/hole.ts', 'js/sql-injection')], dependabot: [dependabotAlert(5, 'low', 1, 'leaky-package')],
  });
  const details = /src\/hole\.ts|js\/sql-injection|leaky-package|GHSA-|listener\.ts|answerHeaders/;
  assert.match(formatReport(result, now), details);
  const log = formatReport(result, now, { publicLog: true });
  assert.doesNotMatch(log, details);
  for (const link of ['code-scanning/507', 'code-scanning/6', 'dependabot/5']) assert.ok(log.includes(`/security/${link}`), link);
});

/** GitHub's answers as `gh api` gives them, one error or answer per call for a path that has several. */
function recordedGitHub(answers) {
  const left = structuredClone(answers);
  const calls = [];
  return { calls, run: (command, args) => {
    const endpoint = args.at(-1);
    calls.push(endpoint);
    const [name] = Object.keys(left).filter((path) => endpoint.startsWith(`repos/${REPOSITORY}/${path}`));
    const answer = Array.isArray(left[name]) ? left[name].shift() : left[name];
    if (answer?.stderr) throw Object.assign(new Error(`Command failed: gh ${args.join(' ')}`), { stderr: answer.stderr });
    return answer;
  } };
}
const quiet = { now: () => NOW, wait: async () => {}, triage: triage(entry()) };

test('the check fails on an open alert, passes when each has a reason, and waits out a brief GitHub outage', async () => {
  const known = JSON.stringify(codeAlert(1, 'high', 60));
  const lines = [];
  const outage = { stderr: 'gh: Bad Gateway (HTTP 502)' };
  const clean = recordedGitHub({ 'private-vulnerability-reporting': '{"enabled":true}', 'dependabot/alerts': [outage, ''], 'code-scanning/alerts': known });
  assert.equal(await main({ ...quiet, run: clean.run, env: {}, log: (line) => lines.push(line) }), true);
  assert.equal(clean.calls.filter((endpoint) => endpoint.includes('/dependabot/')).length, 2);
  assert.doesNotMatch(lines.join('\n'), /FAILED/);

  const open = recordedGitHub({ 'private-vulnerability-reporting': '{"enabled":true}', 'dependabot/alerts': JSON.stringify(dependabotAlert(9, 'low', 0)), 'code-scanning/alerts': known });
  assert.equal(await main({ ...quiet, run: open.run, env: { GITHUB_ACTIONS: 'true' }, log: (line) => lines.push(line) }), false);
  assert.match(lines.at(-1), /FAILED[^]*dependabot#9/);
  assert.doesNotMatch(lines.at(-1), /hono/, 'the run\'s log is public');
});

test('a list the login may not read stops the check and says which one', async () => {
  const refused = { stderr: 'gh: Resource not accessible by integration (HTTP 403)' };
  const github = recordedGitHub({ 'private-vulnerability-reporting': '{"enabled":true}', 'dependabot/alerts': refused, 'code-scanning/alerts': '' });
  await assert.rejects(main({ ...quiet, run: github.run, env: {}, log: () => {} }), /dependabot\/alerts.*Resource not accessible by integration/);
});

test('the nightly full check on main runs the check with read rights only, after its own code scan', () => {
  const { jobs } = YAML.parse(readFileSync(new URL('../.github/workflows/verify-full.yml', import.meta.url), 'utf8'));
  const job = jobs['security-alerts'];
  assert.deepEqual(job.permissions, { contents: 'read', 'security-events': 'read', 'vulnerability-alerts': 'read' });
  assert.equal(job.needs, 'codeql', 'the scan of this commit closes the alerts it fixed first');
  assert.equal(job.if, "${{ !cancelled() && github.ref == 'refs/heads/main' }}", 'a new alert never stops a release or another branch');
  assert.ok(!jobs.verification.needs.includes('security-alerts'));
  assert.equal(job['continue-on-error'], undefined);
  const step = job.steps.find(({ run }) => run === 'npm run check:security-response');
  assert.deepEqual(step.env, { GH_TOKEN: '${{ github.token }}' });
  assert.equal(step.if, undefined);
  assert.equal(step['continue-on-error'], undefined);
});

// Alert #507 as the scan saw it on a6c057dd: the status code given to writeHead, read as a header name.
const LISTENER_LINE = '    response.writeHead(answer.statusCode ?? 502, answerHeaders(answer.headers));';
const statusLocation = { path: 'src/backend/services/fleet/listener.ts', start_line: 2, start_column: 24, end_line: 2, end_column: 48 };
const flaggedAlert = (number, location = statusLocation, sha = 'a6c057dd') => ({
  ...codeAlert(number, 'high', 60, location.path, 'js/remote-property-injection'),
  most_recent_instance: { commit_sha: sha, location },
});
const flaggedEntry = (overrides = {}) => entry({
  rule: 'js/remote-property-injection', location: statusLocation.path, reviewed: FLAGGED_REQUIRED_FROM, revisitBy: '2027-06-20',
  flagged: 'answer.statusCode ?? 502',
  reason: 'The scan flags answer.statusCode ?? 502, the status code passed to writeHead, which is a number and never a header name.',
  ...overrides,
});
const dependabotEntry = () => entry({ source: 'dependabot', number: 4, rule: 'GHSA-aaaa-bbbb-cccc', location: 'hono' });

test('the flagged text is read from the exact columns the scan reports, across lines too', () => {
  const source = `const before = 1;\n${LISTENER_LINE}\n`;
  assert.equal(textAt(source, statusLocation), 'answer.statusCode ?? 502');
  assert.equal(textAt('a(\n  b,\n  c)\nd', { start_line: 1, start_column: 2, end_line: 3, end_column: 5 }), '(\n  b,\n  c)');
  assert.equal(textAt('one line', { start_line: 2, start_column: 1, end_line: 2, end_column: 3 }), undefined);
});

test('a code scanning reason reviewed since the rule began names and quotes the flagged text', () => {
  assert.doesNotThrow(() => parseTriage(triage(flaggedEntry())));
  assert.throws(() => parseTriage(triage(flaggedEntry({ flagged: undefined }))), /needs "flagged": the exact text at the alert's flagged columns/);
  assert.throws(() => parseTriage(triage(flaggedEntry({ reason: 'The header names come from a fixed list, so nothing can be injected here at all.' }))),
    /must quote its flagged text "answer.statusCode \?\? 502" in the reason/);
  assert.throws(() => parseTriage(triage(flaggedEntry({ flagged: '  ' }))), /only a code scanning alert has/);
  assert.throws(() => parseTriage(triage({ ...dependabotEntry(), flagged: 'hono' })), /only a code scanning alert has/);
  assert.doesNotThrow(() => parseTriage(triage(entry({ reviewed: '2026-12-21', revisitBy: '2027-06-01' }))), 'older reasons get it at their next review');
});

test('a reason that explains another expression than the one the scan flags sends the alert back to the queue', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const run = (flaggedText) => evaluateSecurityResponse({
    now, privateReporting: true, codeScanning: [flaggedAlert(507)], triage: triage(flaggedEntry({ number: 507 })), flaggedText,
  });
  const explained = run({ 507: 'answer.statusCode  ??\n 502' });
  assert.equal(explained.rows[0].status, 'triaged', 'spacing and line breaks do not matter');
  const moved = run({ 507: 'answerHeaders(answer.headers)' });
  assert.equal(moved.rows[0].status, 'overdue');
  assert.deepEqual(moved.rows[0].flaggedMoved, { named: 'answer.statusCode ?? 502', flagged: 'answerHeaders(answer.headers)' });
  assert.match(formatReport(moved, now), /the written reason explains "answer\.statusCode \?\? 502", but the scan flags "answerHeaders\(answer\.headers\)"/);
  const unread = run({});
  assert.equal(unread.rows[0].status, 'triaged');
  assert.equal(unread.rows[0].flaggedUnchecked, true);
  assert.match(formatReport(unread, now), /Flagged text not read, so not compared with its written reason: code-scanning#507/);
});

test('the flagged text is read once per file at the scanned commit, only for reasons that name one', async () => {
  const calls = [];
  const source = `const before = 1;\n${LISTENER_LINE}\n`;
  const api = async (endpoint) => {
    calls.push(endpoint);
    if (endpoint.includes('missing.ts')) throw new Error('HTTP 404');
    return JSON.stringify({ encoding: 'base64', content: Buffer.from(source).toString('base64') });
  };
  const flaggedText = await collectFlaggedText({
    api,
    codeScanning: [flaggedAlert(507), flaggedAlert(508), codeAlert(509, 'high', 1), flaggedAlert(510, { ...statusLocation, path: 'src/missing.ts' })],
    triage: triage(flaggedEntry({ number: 507 }), flaggedEntry({ number: 508 }), entry({ number: 509 }),
      flaggedEntry({ number: 510, location: 'src/missing.ts' })),
  });
  assert.deepEqual(flaggedText, { 507: 'answer.statusCode ?? 502', 508: 'answer.statusCode ?? 502' });
  assert.deepEqual(calls, [
    `repos/${REPOSITORY}/contents/src/backend/services/fleet/listener.ts?ref=a6c057dd`,
    `repos/${REPOSITORY}/contents/src/missing.ts?ref=a6c057dd`,
  ]);
});
