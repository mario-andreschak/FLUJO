// Turns the case set into comparison cases: dates filled in for the day of the run,
// long audit logs written out, and fields the comparison API does not know removed.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CASE_SET = path.join(path.dirname(fileURLToPath(import.meta.url)), 'unhobble-core.json');
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function loadCaseSet(file = DEFAULT_CASE_SET) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

const pad = (value) => String(value).padStart(2, '0');

/** `{{date:+N}}` and `{{weekday:+N}}` as this machine's local calendar shows them N days after `now`. */
export function fillDates(text, now = new Date()) {
  return text.replace(/\{\{(date|weekday):([+-]\d+)\}\}/g, (_, kind, offset) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + Number(offset));
    return kind === 'date'
      ? `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
      : WEEKDAYS[day.getDay()];
  });
}

const USERS = ['alice', 'bjorn', 'chen', 'dara', 'emil', 'fatima'];

/** A long, fixed audit log: too big to stay in the conversation, so it becomes a stored result. */
export function auditLog({ entries, failed = 0, marker = 'FAILED', lastUser, event }) {
  const failedAt = new Set(Array.from({ length: failed }, (_, index) => Math.floor(((index + 1) * entries) / (failed + 1))));
  const lines = [];
  for (let index = 0; index < entries; index++) {
    const day = 1 + (index % 28);
    const user = event?.user && index === event.at ? event.user : index === entries - 1 && lastUser ? lastUser : USERS[index % USERS.length];
    let text = `step ${index + 1} of the nightly pipeline finished`;
    if (failedAt.has(index)) text = `step ${index + 1} of the nightly pipeline ${marker}`;
    if (event && index === event.at) text = event.text;
    const date = event && index === event.at ? event.date : `2026-11-${pad(day)}`;
    lines.push(`${date}T0${index % 10}:${pad(index % 60)}:00Z user=${user} ${text}`);
  }
  return lines.join('\n');
}

/** The cases of one flow, ready for POST /api/harness/comparisons. */
export function comparisonCases(caseSet, flow, { now = new Date(), groups } = {}) {
  return caseSet.cases
    .filter((item) => item.flow === flow && (!groups || groups.includes(item.group)))
    .map((item) => {
      const filled = JSON.parse(fillDates(JSON.stringify(item), now));
      delete filled.flow;
      delete filled.auditLog;
      if (item.auditLog) filled.toolResults = { ...filled.toolResults, get_audit_log: auditLog(item.auditLog) };
      return filled;
    });
}

export function flowsOf(caseSet, groups) {
  return [...new Set(caseSet.cases.filter((item) => !groups || groups.includes(item.group)).map((item) => item.flow))];
}
