import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Points FLUJO at a new operator secret in `directory`. On macOS and Linux
 * FLUJO refuses a secret file that other accounts can read, so it is created
 * private; Windows does not run that check, which is how a readable file once
 * passed locally and failed in CI.
 */
export async function provisionOperatorSecret(directory: string): Promise<string> {
  const file = path.join(directory, 'secret');
  await fs.writeFile(file, randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' });
  process.env.FLUJO_ENCRYPTION_SECRET_FILE = file;
  return file;
}
