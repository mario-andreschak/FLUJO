import os from 'node:os';
import path from 'node:path';
import { findInTerminal } from '@/backend/services/fleet/programCheck';

/**
 * Whether Claude Code is there, and the command that signs in to it. Its own installer puts it into a folder where a
 * terminal often does not look, so the command names that folder. WinGet puts it where a new terminal finds it.
 */
export async function inspectClaudeSetup(): Promise<{ installed: boolean; loginCommand: string }> {
  const program = await findInTerminal('claude');
  const isInOwnFolder = program ? path.dirname(program) === path.join(os.homedir(), '.local', 'bin') : process.platform !== 'win32';
  return { installed: program !== null, loginCommand: `${isInOwnFolder ? '~/.local/bin/claude' : 'claude'} auth login` };
}
