// Security response check (#565). Lists every open Dependabot and code
// scanning alert, compares its age with the response targets in SECURITY.md,
// and accepts an alert as handled only when docs/security/alert-triage.json
// gives a written reason that has not expired. A code scanning reason that
// names the flagged expression (`flagged`) holds only while the scan still
// flags exactly that text. Nothing here dismisses alerts. The nightly full check
// runs it on main (security-alerts in verify-full.yml). Anyone can read that log,
// so there it names alerts only by number and link, never by rule and file.
//
//   node scripts/security-response-check.mjs           # live GitHub data
//   node scripts/security-response-check.mjs --json    # machine-readable result
//
// Exit code 1 means: private reporting is off, an open alert has no current
// reason, or the triage file is invalid.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readGitHub, reasonOf } from './github-run-watch.mjs';

export const REPOSITORY = 'mario-andreschak/FLUJO';
export const TRIAGE_FILE = new URL('../docs/security/alert-triage.json', import.meta.url);

/** Days after an alert or report arrives: first look (triage) and fix released. */
export const RESPONSE_TARGETS = Object.freeze({
  critical: Object.freeze({ triage: 2, fix: 7 }),
  high: Object.freeze({ triage: 7, fix: 30 }),
  medium: Object.freeze({ triage: 30, fix: 90 }),
  low: Object.freeze({ triage: 90, fix: 180 }),
});

/** How long each kind of written reason holds before someone must look again. */
export const TRIAGE_DECISIONS = Object.freeze({
  'false-positive': 180,
  'by-design': 180,
  'fixed-pending-scan': 30,
  'waiting-for-upstream': 60,
});

/**
 * Code scanning reasons reviewed from this day on name the exact text the scan
 * flags (`flagged`) and quote it, because alert #507 was explained twice from
 * its line while the scan flagged another expression on it. Older reasons get
 * it at their next review.
 */
export const FLAGGED_REQUIRED_FROM = '2026-12-22';

const SOURCES = ['dependabot', 'code-scanning'];
const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const days = (count) => `${count} day${count === 1 ? '' : 's'}`;
const sameCode = (text) => String(text).replace(/\s+/g, ' ').trim();

/**
 * The source text a code scanning location covers. Lines and columns count
 * from 1 and the end column is just past the flagged text, as the GitHub API
 * reports them; `undefined` when the location does not fit the source.
 */
export function textAt(source, location) {
  const lines = String(source).split(/\r?\n/);
  const { start_line: startLine, start_column: startColumn = 1, end_line: endLine = startLine, end_column: endColumn } = location ?? {};
  if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(endLine) || endLine < startLine || endLine > lines.length) {
    return undefined;
  }
  const picked = lines.slice(startLine - 1, endLine);
  if (Number.isSafeInteger(endColumn)) picked[picked.length - 1] = picked[picked.length - 1].slice(0, endColumn - 1);
  picked[0] = picked[0].slice(startColumn - 1);
  return picked.join('\n');
}

export function severityOf(source, alert) {
  const value = source === 'dependabot'
    ? alert.security_advisory?.severity
    : alert.rule?.security_severity_level ?? { error: 'high', warning: 'medium', note: 'low' }[alert.rule?.severity];
  return Object.hasOwn(RESPONSE_TARGETS, value) ? value : 'medium';
}

const ruleOf = (source, alert) => (source === 'dependabot' ? alert.security_advisory?.ghsa_id : alert.rule?.id);
const locationOf = (source, alert) => (source === 'dependabot'
  ? alert.dependency?.package?.name
  : alert.most_recent_instance?.location?.path);

/** Validate the written reasons. Invalid entries fail loudly instead of hiding alerts. */
export function parseTriage(document) {
  if (!document || document.schemaVersion !== 1 || !Array.isArray(document.alerts)) {
    throw new Error('alert-triage.json must have schemaVersion 1 and an alerts list.');
  }
  const seen = new Set();
  return document.alerts.map((entry, index) => {
    const where = `alert-triage.json entry ${index + 1}`;
    if (!SOURCES.includes(entry?.source) || !Number.isSafeInteger(entry.number) || entry.number < 1) {
      throw new Error(`${where} needs a source (${SOURCES.join(' or ')}) and an alert number.`);
    }
    const key = `${entry.source}#${entry.number}`;
    if (seen.has(key)) throw new Error(`${where} repeats ${key}.`);
    seen.add(key);
    if (typeof entry.rule !== 'string' || !entry.rule || typeof entry.location !== 'string' || !entry.location) {
      throw new Error(`${where} (${key}) must name the alert's rule and location so a moved alert is looked at again.`);
    }
    const maxDays = TRIAGE_DECISIONS[entry.decision];
    if (!maxDays) throw new Error(`${where} (${key}) needs a decision: ${Object.keys(TRIAGE_DECISIONS).join(', ')}.`);
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 40) {
      throw new Error(`${where} (${key}) needs a written reason a reviewer can check (at least 40 characters).`);
    }
    if (entry.flagged !== undefined && (entry.source !== 'code-scanning' || typeof entry.flagged !== 'string' || !sameCode(entry.flagged))) {
      throw new Error(`${where} (${key}) gives "flagged", which only a code scanning alert has: the exact text the scan flags.`);
    }
    if (entry.source === 'code-scanning' && entry.flagged === undefined && String(entry.reviewed) >= FLAGGED_REQUIRED_FROM) {
      throw new Error(`${where} (${key}) needs "flagged": the exact text at the alert's flagged columns `
        + `(most_recent_instance.location of gh api repos/${REPOSITORY}/code-scanning/alerts/${entry.number}), quoted in the reason too. `
        + 'Read that expression before calling the alert fixed or a false alarm.');
    }
    if (entry.flagged !== undefined && !sameCode(entry.reason).includes(sameCode(entry.flagged))) {
      throw new Error(`${where} (${key}) must quote its flagged text "${sameCode(entry.flagged)}" in the reason, so the reason explains what the scan flags.`);
    }
    const reviewed = DATE.test(entry.reviewed ?? '') ? Date.parse(`${entry.reviewed}T00:00:00Z`) : NaN;
    const revisitBy = DATE.test(entry.revisitBy ?? '') ? Date.parse(`${entry.revisitBy}T00:00:00Z`) : NaN;
    if (!Number.isFinite(reviewed) || !Number.isFinite(revisitBy) || revisitBy < reviewed
        || revisitBy - reviewed > maxDays * DAY_MS) {
      throw new Error(`${where} (${key}) needs reviewed and revisitBy dates (YYYY-MM-DD) at most ${maxDays} days apart.`);
    }
    return { ...entry, key, revisitByMs: revisitBy };
  });
}

/**
 * Pure evaluation of the security response state. An expired or mismatched
 * reason does not block anything forever: the alert simply returns to the
 * queue and is judged by its age again.
 */
export function evaluateSecurityResponse({ now = Date.now(), privateReporting, dependabot = [], codeScanning = [], triage, flaggedText = {} }) {
  const entries = parseTriage(triage);
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const used = new Set();
  const rows = [];
  for (const [source, alerts] of [['dependabot', dependabot], ['code-scanning', codeScanning]]) {
    for (const alert of alerts) {
      const severity = severityOf(source, alert);
      const created = Date.parse(alert.created_at);
      const ageDays = Number.isFinite(created) ? Math.max(0, Math.floor((now - created) / DAY_MS)) : Infinity;
      const key = `${source}#${alert.number}`;
      const entry = byKey.get(key);
      if (entry) used.add(key);
      const rule = ruleOf(source, alert);
      const location = locationOf(source, alert);
      const flaggedNow = source === 'code-scanning' && entry?.flagged !== undefined && Object.hasOwn(flaggedText, alert.number)
        ? flaggedText[alert.number] : undefined;
      const flaggedMoved = typeof flaggedNow === 'string' && sameCode(flaggedNow) !== sameCode(entry.flagged);
      const mismatched = Boolean(entry) && (entry.rule !== rule || entry.location !== location || flaggedMoved);
      const current = Boolean(entry) && !mismatched && now < entry.revisitByMs + DAY_MS;
      const targets = RESPONSE_TARGETS[severity];
      const status = current ? 'triaged'
        : ageDays > targets.fix ? 'overdue'
          : ageDays > targets.triage ? 'needs-triage' : 'new';
      rows.push({
        key, source, number: alert.number, severity, rule, location, ageDays, status,
        ...(current ? { decision: entry.decision, revisitBy: entry.revisitBy } : {}),
        ...(entry && !current ? { expiredOrMoved: true } : {}),
        ...(flaggedMoved ? { flaggedMoved: { named: sameCode(entry.flagged), flagged: sameCode(flaggedNow) } } : {}),
        ...(entry?.flagged !== undefined && typeof flaggedNow !== 'string' ? { flaggedUnchecked: true } : {}),
      });
    }
  }
  const failures = [];
  if (privateReporting !== true) {
    failures.push('Private vulnerability reporting is off. Turn it on in the repository settings under Code security.');
  }
  for (const row of rows) {
    if (row.status === 'triaged') continue;
    failures.push(`${row.key} (${row.severity}, ${days(row.ageDays)} old) ${row.expiredOrMoved ? 'is open and its written reason ran out or no longer fits' : 'has no written reason'}: `
      + `https://github.com/${REPOSITORY}/security/${row.source}/${row.number}`);
  }
  const counts = Object.fromEntries(['critical', 'high', 'medium', 'low'].map((severity) => [severity, rows.filter((row) => row.severity === severity).length]));
  const byStatus = Object.fromEntries(['triaged', 'new', 'needs-triage', 'overdue'].map((status) => [status, rows.filter((row) => row.status === status).length]));
  const stale = entries.filter((entry) => !used.has(entry.key)).map((entry) => entry.key);
  return { privateReporting: privateReporting === true, total: rows.length, counts, byStatus, rows, stale, failures };
}

/**
 * The text each open code scanning alert flags now, for the alerts whose written
 * reason names one: read at the commit the scan looked at, once per file. A file
 * that cannot be read leaves its alerts unchecked instead of failing the check.
 */
export async function collectFlaggedText({ api, codeScanning, triage }) {
  const named = new Set(parseTriage(triage)
    .filter((entry) => entry.source === 'code-scanning' && entry.flagged !== undefined).map((entry) => entry.number));
  const files = new Map();
  const flaggedText = {};
  for (const alert of codeScanning) {
    const instance = alert.most_recent_instance;
    if (!named.has(alert.number) || !instance?.commit_sha || !instance.location?.path) continue;
    const file = `${instance.commit_sha}:${instance.location.path}`;
    if (!files.has(file)) {
      let text;
      try {
        const path = instance.location.path.split('/').map(encodeURIComponent).join('/');
        const answer = JSON.parse(await api(`repos/${REPOSITORY}/contents/${path}?ref=${encodeURIComponent(instance.commit_sha)}`));
        if (answer?.encoding === 'base64' && typeof answer.content === 'string') text = Buffer.from(answer.content, 'base64').toString('utf8');
      } catch { /* left unchecked, and the report says so */ }
      files.set(file, text);
    }
    const text = files.get(file) === undefined ? undefined : textAt(files.get(file), instance.location);
    if (text !== undefined) flaggedText[alert.number] = text;
  }
  return flaggedText;
}

function jsonLines(text) {
  return text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

/** Read live state through the GitHub CLI; `api` is replaceable for tests. */
export async function collectSecurityState({ api }) {
  const reporting = JSON.parse(await api(`repos/${REPOSITORY}/private-vulnerability-reporting`));
  return {
    privateReporting: reporting?.enabled === true,
    dependabot: jsonLines(await api(`repos/${REPOSITORY}/dependabot/alerts?state=open&per_page=100`, true)),
    codeScanning: jsonLines(await api(`repos/${REPOSITORY}/code-scanning/alerts?state=open&per_page=100`, true)),
  };
}

const WHAT_TO_DO = `What to do:
  Open each link; it needs a login that can see the security alerts of this repository.
  Fix it: raise the package to its fixed version ("overrides" in package.json reaches a package that another one brings in), or
  repair the flagged code. The alert closes by itself after the fix is on main.
  Or, when nothing can go wrong there, settle a code scanning alert on GitHub with two or three true sentences about that place.
  An alert that has to wait gets its reason in docs/security/alert-triage.json.
  "npm run check:security-response" on your computer names the rule and the place of every alert.
  More: docs/security/vulnerability-response.md`;

export function formatReport(result, now = Date.now(), { publicLog = false } = {}) {
  const lines = [
    `Security response check for ${REPOSITORY} (${new Date(now).toISOString().slice(0, 10)})`,
    `Private vulnerability reporting: ${result.privateReporting ? 'on' : 'OFF'}`,
    `Open alerts: ${result.total} (${Object.entries(result.counts).map(([severity, count]) => `${count} ${severity}`).join(', ')})`,
    `  with a current written reason: ${result.byStatus.triaged}`,
    `  new, inside the first-look target: ${result.byStatus.new}`,
    `  waiting for a first look: ${result.byStatus['needs-triage']}`,
    `  past the fix target: ${result.byStatus.overdue}`,
  ];
  const open = result.rows.filter((row) => row.status !== 'triaged');
  if (open.length && !publicLog) {
    lines.push('', 'Needs attention:');
    for (const row of open) {
      lines.push(`  ${row.key} ${row.severity} ${row.rule} ${row.location} - ${days(row.ageDays)}, ${row.status}${row.expiredOrMoved ? ' (reason expired or alert moved)' : ''}`);
      if (row.flaggedMoved) lines.push(`    the written reason explains "${row.flaggedMoved.named}", but the scan flags "${row.flaggedMoved.flagged}"`);
    }
  }
  const unchecked = result.rows.filter((row) => row.flaggedUnchecked).map((row) => row.key);
  if (unchecked.length) lines.push('', `Flagged text not read, so not compared with its written reason: ${unchecked.join(', ')}`);
  if (result.stale.length) {
    lines.push('', `Closed alerts still listed in alert-triage.json (remove them): ${result.stale.join(', ')}`);
  }
  if (result.failures.length) lines.push('', 'FAILED:', ...result.failures.map((failure) => `  ${failure}`));
  if (open.length) lines.push('', WHAT_TO_DO);
  return lines.join('\n');
}

const runCommand = (command, args) => execFileSync(command, args,
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });

/** Prints the state of the alerts and says whether each open one is taken care of. */
export async function main({ run = runCommand, env = process.env, json = false, triage, now = Date.now, wait, log = console.log } = {}) {
  const api = async (endpoint, paginate = false) => {
    try {
      return await readGitHub(() => run('gh', ['api', ...(paginate ? ['--paginate', '--jq', '.[] | @json'] : []), endpoint]), { what: `reading ${endpoint}`, wait });
    } catch (error) {
      throw new Error(`GitHub did not give ${endpoint}: ${reasonOf(error)}`, { cause: error });
    }
  };
  const reasons = triage ?? JSON.parse(await readFile(TRIAGE_FILE, 'utf8'));
  const state = await collectSecurityState({ api });
  const flaggedText = await collectFlaggedText({ api, codeScanning: state.codeScanning, triage: reasons });
  const result = evaluateSecurityResponse({ now: now(), triage: reasons, ...state, flaggedText });
  log(json ? JSON.stringify(result, null, 2) : formatReport(result, now(), { publicLog: env.GITHUB_ACTIONS === 'true' }));
  return result.failures.length === 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!await main({ json: process.argv.includes('--json') })) process.exitCode = 1;
  } catch (error) {
    console.error(`Security response check could not run: ${error.message}`);
    process.exitCode = 1;
  }
}
