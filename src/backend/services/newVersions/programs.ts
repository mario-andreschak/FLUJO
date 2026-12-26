import path from 'node:path';
import { createMcpInstallerEnvironment } from '@/backend/services/mcp/installerEnvironment';
import { resolvePlaywrightBrowsersPath } from '@/backend/services/mcp/shippedServers';
import type { RenewalProblem } from '@/shared/types/newVersions';
import { npmCli } from '@/utils/process/npmCli';
import { runToEnd } from '@/utils/process/runToEnd';

/** How this person's npm and Git reach the network. */
const NETWORK_VARIABLES = /^(?:https?_proxy|all_proxy|no_proxy|node_extra_ca_certs|ssl_cert_(?:file|dir)|git_ssl_cainfo|npm_config_(?:registry|userconfig|globalconfig|cache|cafile|proxy|https_proxy|noproxy)|playwright_download_(?:host|connection_timeout))$/i;

/** Node.js then accepts the certificates this computer trusts, such as those of a company that looks into encrypted traffic (scripts/launch-next.mjs). */
const TRUST_OF_COMPUTER = '--use-system-ca';

/** Keeps FLUJO's keys and settings away from what npm and Git run. */
export function programEnvironment(node = process.execPath): NodeJS.ProcessEnv {
  const network = Object.entries(process.env).filter(([name]) => NETWORK_VARIABLES.test(name));
  const environment = createMcpInstallerEnvironment();
  const trustsComputer = process.env.NODE_OPTIONS?.includes(TRUST_OF_COMPUTER);
  return {
    ...environment, ...Object.fromEntries(network),
    PATH: [path.dirname(node), environment.PATH].join(path.delimiter),
    ...(trustsComputer && { NODE_OPTIONS: TRUST_OF_COMPUTER }),
    GIT_TERMINAL_PROMPT: '0',
    PLAYWRIGHT_BROWSERS_PATH: resolvePlaywrightBrowsersPath(),
    // The browser of the browser tool is fetched on its own: without it, the new version still works.
    FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: '1',
  };
}

const PROBLEMS: Array<[RenewalProblem, RegExp]> = [
  ['noSpace', /ENOSPC|EDQUOT|no space left|not enough space|disk full/i],
  ['offline', /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|\bE\w*TIMED?OUT\b|ENETUNREACH|EHOSTUNREACH|could not resolve host|could not connect|failed to connect|unable to access/i],
  ['noRights', /EACCES|EPERM|EROFS|permission denied|access is denied/i],
];

export class RenewalFailure extends Error {
  constructor(readonly reason: RenewalProblem | 'stopped', detail: string) {
    super(detail);
    this.name = 'RenewalFailure';
  }

  /** The build can hold this class more than once, so its name counts. */
  static from(error: unknown): RenewalFailure {
    if (error instanceof Error && error.name === 'RenewalFailure') return error as RenewalFailure;
    const detail = error instanceof Error ? error.message : String(error);
    return new RenewalFailure(PROBLEMS.find(([, words]) => words.test(detail))?.[0] ?? 'notReady', detail);
  }
}

const KEPT_OUTPUT = 4_000;

const programs = ((globalThis as { __flujoVersionPrograms?: { stop: AbortController } }).__flujoVersionPrograms ??= { stop: new AbortController() });

/** Ends what npm and Git still do for a new version: when FLUJO ends, the person says so, or for the reason given. */
export const endPrograms = (why = new RenewalFailure('interrupted', '')) => programs.stop.abort(why);

/** For what comes after that. */
export const allowPrograms = () => { programs.stop = new AbortController(); };

export const untilEnded = () => programs.stop.signal;
export const throwIfEnded = () => untilEnded().throwIfAborted();

export async function runProgram(program: string, args: string[], cwd: string, node?: string, extra?: Record<string, string>): Promise<string> {
  const { signal } = programs.stop;
  const { code, output } = await runToEnd([program, ...args], { cwd, env: { ...programEnvironment(node), ...extra }, signal });
  if (signal.aborted) throw signal.reason;
  if (code !== 0) throw RenewalFailure.from(output.trim().slice(-KEPT_OUTPUT) || `${path.basename(program)} ${args[0]} ended with ${code}.`);
  return output;
}

export const runGit = (args: string[], cwd: string) => runProgram('git', args, cwd);

export const runNpm = async (args: string[], cwd: string, node = process.execPath) =>
  runProgram(node, [await npmCli(), ...args], cwd, node);
