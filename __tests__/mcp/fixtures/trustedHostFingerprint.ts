import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

/**
 * Synchronous fixture digests in the exact format of
 * fingerprintTrustedHostSourceAsync / fingerprintTrustedHostExecutableAsync.
 * Fixtures install approvals synchronously; every production launch, consent
 * and dispatch check recomputes these digests with the async inspectors, so a
 * format difference fails the trusted-host suites instead of passing silently.
 */
export function fingerprintTrustedHostExecutable(filename: string): string {
  if (filename !== process.execPath) return sha256Of(filename);
  return nodeDigest ??= sha256Of(filename);
}
/** Node itself is over 100 MB and stays the same, so a test file reads it once. */
let nodeDigest: string | undefined;
const sha256Of = (filename: string) => createHash('sha256').update(fs.readFileSync(filename)).digest('hex');

export function fingerprintTrustedHostSource(sourceRoot: string): string {
  const root = path.resolve(sourceRoot);
  const tree = createHash('sha256').update('flujo:mcp:trusted-host-source:v1\0');
  const visit = (directory: string): void => {
    const before = fs.lstatSync(directory, { bigint: true });
    tree.update(JSON.stringify(['directory', path.relative(root, directory).split(path.sep).join('/'), String(before.mode)]));
    const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const filename = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Fixture sources contain no links.');
      if (entry.isDirectory()) { visit(filename); continue; }
      const descriptor = fs.openSync(filename, 'r');
      try {
        const stat = fs.fstatSync(descriptor, { bigint: true });
        const content = createHash('sha256').update(fs.readFileSync(descriptor)).digest('hex');
        tree.update(JSON.stringify(['file', path.relative(root, filename).split(path.sep).join('/'), String(stat.mode), content]));
      } finally {
        fs.closeSync(descriptor);
      }
    }
  };
  visit(root);
  return tree.digest('hex');
}

/** As after a start of FLUJO: every program is read again before its next use. */
export function forgetReadExecutables(): void {
  const kept = Reflect.get(globalThis, Symbol.for('FLUJO:stamped-inspection:trusted-host-executable-fingerprint:v1')) as { results: Map<string, unknown> };
  kept.results.clear();
}
