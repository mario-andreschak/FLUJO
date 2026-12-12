import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * What an acceptance run's evidence must never hold: a request's Authorization header (even
 * with its value replaced) or text shaped like a provider key or bearer token. Findings name
 * the file and the kind of text, never the text itself.
 */
export const SECRET_PATTERNS = Object.freeze([
  ['Authorization header', /authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)\b/i],
  ['bearer token', /\bbearer\s+(?!\[private\])[A-Za-z0-9._~+/=-]{20,}/i],
  ['OpenRouter key', /\bsk-or-v1-[A-Za-z0-9]{16,}/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{16,}/],
  ['OpenAI-style key', /\bsk-(?!or-|ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/],
  ['Google key', /\bAIza[0-9A-Za-z_-]{30,}/],
]);

/** Names of the secret patterns that occur in `text`. */
export function secretKindsIn(text) {
  return SECRET_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind);
}

async function filesUnder(entry) {
  const stat = await fs.stat(entry);
  if (!stat.isDirectory()) return [entry];
  const names = await fs.readdir(entry);
  return (await Promise.all(names.map((name) => filesUnder(path.join(entry, name))))).flat();
}

/** Scans files and folders; returns `{ file, kind }` for each finding, `file` relative to `root`. */
export async function scanEvidence(root, entries) {
  const findings = [];
  for (const entry of entries) {
    for (const file of await filesUnder(entry)) {
      const text = await fs.readFile(file, 'utf8');
      for (const kind of secretKindsIn(text)) findings.push({ file: path.relative(root, file), kind });
    }
  }
  return findings;
}
