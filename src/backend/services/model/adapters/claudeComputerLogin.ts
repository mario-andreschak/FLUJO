import { execFile } from 'node:child_process';
import * as nodeModule from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import once from 'lodash/once';
import { assertHostAccess, mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import { prepareClaudeRuntimeEnvironment } from './claudeRuntimeHome';

/** Why a Claude model without a token from `claude setup-token` does not run for this person. */
export const CLAUDE_COMPUTER_LOGIN_ONE_PERSON = 'This Claude model has no token from `claude setup-token`, so it would use the '
  + 'Claude login of the computer running FLUJO, which belongs to one person. Add a token to the model in AI models to use Claude here.';

/** `claude auth status` answers in about a second; a slower answer counts as "not signed in". */
const STATUS_MS = 15_000;

export interface ClaudeCodeProgram {
  command: string;
  args: string[];
}

/** Only the report about the whole process tells this, and FLUJO stands still while it is made. */
const hasGlibc = once(() => {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return Boolean(report?.header?.glibcVersionRuntime);
});

const isFile = (file: string) => fs.stat(file).then(stat => stat.isFile(), () => false);

/** The Claude Code program the Agent SDK starts: its `cli.js` (run by Node) or its platform binary. */
export async function claudeCodeProgram(): Promise<ClaudeCodeProgram | undefined> {
  try {
    // Preserve native resolution in production, as shippedWorkspacePackages does.
    // Webpack rewrites a direct dynamic createRequire call into a broken shim.
    const nativeCreateRequire: typeof nodeModule.createRequire = Reflect.get(nodeModule, 'createRequire');
    const resolver = nativeCreateRequire(path.join(process.cwd(), 'package.json'));
    const sdk = resolver.resolve('@anthropic-ai/claude-agent-sdk');
    const sdkResolver = nativeCreateRequire(sdk);
    // SDK releases ship either cli.js or a platform-specific native package.
    const cli = path.join(path.dirname(sdk), 'cli.js');
    if (await isFile(cli)) return { command: process.execPath, args: [cli] };
    let suffix = `${process.platform}-${process.arch}`;
    if (process.platform === 'linux' && !hasGlibc()) suffix += '-musl';
    const pkg = sdkResolver.resolve(`@anthropic-ai/claude-agent-sdk-${suffix}/package.json`);
    const executable = path.join(path.dirname(pkg), process.platform === 'win32' ? 'claude.exe' : 'claude');
    return await isFile(executable) ? { command: executable, args: [] } : undefined;
  } catch { return undefined; }
}

/**
 * Whether `claude auth status --json` reports a Claude subscription login.
 * Only these two fields are read; everything else in it (such as the e-mail
 * address) is ignored and never logged.
 */
export function reportsSubscriptionLogin(output: string): boolean {
  try {
    const status: unknown = JSON.parse(output);
    return Boolean(status && typeof status === 'object'
      && 'loggedIn' in status && status.loggedIn === true
      && 'authMethod' in status && status.authMethod === 'claude.ai');
  } catch { return false; }
}

export interface ComputerClaudeLoginDependencies {
  mayUse: () => Promise<boolean>;
  program: () => Promise<ClaudeCodeProgram | undefined>;
  /** Runs the program and resolves its standard output; rejects only when host access is denied. */
  run: (program: ClaudeCodeProgram, args: string[], options: { cwd: string; env: Record<string, string> }) => Promise<string>;
}

const COMPUTER: ComputerClaudeLoginDependencies = {
  mayUse: () => mayUseComputerSignIn(),
  program: claudeCodeProgram,
  run: async (program, args, { cwd, env }) => {
    await assertHostAccess('command-line-model');
    return new Promise(resolve => {
      const childEnv: NodeJS.ProcessEnv = { ...process.env };
      for (const name of Object.keys(childEnv)) delete childEnv[name];
      Object.assign(childEnv, env);
      execFile(program.command, [...program.args, ...args],
        { cwd, env: childEnv, timeout: STATUS_MS, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' },
        (_error: Error | null, stdout: string) => resolve(stdout ?? ''));
    });
  },
};

/**
 * Whether a Claude model without a token works for the current person: they
 * may use the computer's own sign-in, and Claude Code, started exactly as such
 * a model starts it, reports a Claude subscription login. Asking uses no
 * allowance and FLUJO never reads the login itself. Never throws.
 */
export async function isComputerClaudeLoginReady(dependencies: ComputerClaudeLoginDependencies = COMPUTER): Promise<boolean> {
  try {
    if (!(await dependencies.mayUse())) return false;
    const program = await dependencies.program();
    if (!program) return false;
    const runtime = await prepareClaudeRuntimeEnvironment({ computerLogin: true });
    const env = { ...runtime.env };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    delete env.ANTHROPIC_API_KEY;
    return reportsSubscriptionLogin(await dependencies.run(program, ['auth', 'status', '--json'], { cwd: runtime.workingDirectory, env }));
  } catch { return false; }
}
