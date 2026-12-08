import path from 'node:path';
import { getDataDir } from '@/utils/paths';

/** One agy profile FLUJO owns: the computer's Google account, or one Gemini API key. */
export interface AntigravityProfile {
  readonly id: 'account' | `key-${string}`;
  readonly mode: 'account' | 'api-key';
  readonly root: string;
  readonly geminiDir: string;
  readonly workDir: string;
  readonly logDir: string;
}

function profileAt(id: AntigravityProfile['id'], mode: AntigravityProfile['mode']): AntigravityProfile {
  const root = path.join(getDataDir(), 'antigravity', id);
  return { id, mode, root, geminiDir: path.join(root, 'gemini'), workDir: path.join(root, 'work'), logDir: path.join(root, 'logs') };
}

export function antigravityAccountProfile(): AntigravityProfile {
  return profileAt('account', 'account');
}

export async function antigravityProfileFor(apiKey: string): Promise<AntigravityProfile> {
  throw new Error('API-key profiles come with the Antigravity ACP backend.');
}
