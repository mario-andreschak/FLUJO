/**
 * FLUJO refuses an operator secret that other accounts can read, but only on
 * macOS and Linux. A test that wrote the file with default permissions passed
 * on Windows and failed in CI on the other systems (PR #1450).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

const testsRoot = path.resolve(__dirname, '..');

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async entry => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full);
    return /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [full] : [];
  }));
  return nested.flat();
}

it('every test that sets FLUJO_ENCRYPTION_SECRET_FILE creates the secret private', async () => {
  const offenders: string[] = [];
  for (const file of await sourceFiles(testsRoot)) {
    if (file === __filename) continue;
    const text = await fs.readFile(file, 'utf8');
    if (/process\.env\.FLUJO_ENCRYPTION_SECRET_FILE\s*=(?!=)/.test(text) && !/0o600/.test(text)) {
      offenders.push(path.relative(testsRoot, file));
    }
  }
  expect({
    offenders,
    fix: 'Call provisionOperatorSecret(directory) from __tests__/fixtures/operatorSecret.ts, or write the file with { mode: 0o600 }.',
  }).toEqual(expect.objectContaining({ offenders: [] }));
});
