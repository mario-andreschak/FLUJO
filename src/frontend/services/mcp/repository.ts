import { readNdjsonStream } from '@/frontend/utils/ndjsonReader';
import { SERVER_DIR_PREFIX, type MCPServerConfig, type MCPStdioConfig } from '@/shared/types/mcp';
import { parseRepositoryConfig } from '@/utils/mcp/configparse';

export interface CommandResult {
  success: boolean;
  output: string;
  /** The person stopped it, which also ended the command. */
  cancelled?: boolean;
}

const askGit = (body: Record<string, unknown>, signal?: AbortSignal) => fetch('/api/git', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
  signal,
});

/** Runs the install or build command of a downloaded app. Each piece of its output goes to `onOutput` as it arrives. */
export async function runRepositoryCommand(
  step: 'install' | 'build',
  { folder, command, onOutput, signal }: { folder: string; command: string; onOutput: (chunk: string) => void; signal?: AbortSignal },
): Promise<CommandResult> {
  let result: CommandResult = { success: false, output: '' };
  try {
    const response = await askGit({ action: step, savePath: folder, [step === 'install' ? 'installCommand' : 'buildCommand']: command }, signal);
    if (response.ok) {
      await readNdjsonStream(response, event => {
        if (event.type === 'stdout' || event.type === 'stderr') onOutput(event.data);
        else if (event.type === 'result') result = { success: event.success, output: event.commandOutput ?? '' };
      });
    } else {
      const { error } = await response.json().catch(() => ({})) as { error?: string };
      result = { success: false, output: error ?? '' };
    }
  } catch (error) {
    if (!signal?.aborted) result = { success: false, output: error instanceof Error ? error.message : String(error) };
  }
  return signal?.aborted ? { success: false, output: result.output, cancelled: true } : result;
}

/** A link can lead to one folder of a repository that holds several apps: `/tree/<branch>/<folder>`. */
function partsOf(link: string): { owner: string; repository: string; branch?: string; subfolder: string } {
  const [owner = '', repository = '', view, branch, ...folders] = new URL(link).pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!owner || !repository) throw new Error(link);
  const name = repository.replace(/\.git$/i, '');
  return view === 'tree' ? { owner, repository: name, branch, subfolder: folders.join('/') } : { owner, repository: name, subfolder: '' };
}

export function repositoryAddress(link: string): string {
  const { owner, repository } = partsOf(link);
  return `https://github.com/${owner}/${repository}`;
}

async function download(repositoryUrl: string, branch: string | undefined, folder: string, signal?: AbortSignal): Promise<{ folder: string; envExample: string; keptAs?: string }> {
  const response = await askGit({ action: 'clone', repoUrl: `${repositoryUrl}.git`, savePath: folder, branch }, signal);
  const answer = await response.json() as { error?: string; relativePath?: string; envExample?: string; keptAs?: string };
  if (!answer.relativePath) throw new Error(answer.error || repositoryUrl);
  return { folder: answer.relativePath.replace(/\\/g, '/'), envExample: answer.envExample ?? '', keptAs: answer.keptAs };
}

/** Each branch has a folder of its own, so an app from one never replaces the app from another. */
const folderOf = ({ owner, repository, branch }: { owner: string; repository: string; branch?: string }) =>
  `${SERVER_DIR_PREFIX}/${owner}-${repository}${branch ? `@${branch.replace(/[^\w.-]/g, '_')}` : ''}`;

const variablesIn = (text: string): Record<string, string> => Object.fromEntries(text.split('\n')
  .filter(line => !line.trim().startsWith('#'))
  .map(line => line.split('=').map(part => part.trim()))
  .filter(([name, value]) => name && value)
  .map(([name, ...value]) => [name, value.join('=')]));

export type RepositoryStep = 'download' | 'install' | 'build';

/**
 * Downloads a repository, finds out how its app starts, and installs and builds it. `isReady` is false when nothing
 * says how to start it or a step failed; then the person can complete `config` by hand.
 */
export async function prepareRepository(link: string, { onStep, onOutput, signal }: {
  onStep: (step: RepositoryStep) => void;
  onOutput: (chunk: string) => void;
  signal?: AbortSignal;
}): Promise<{
  config: Partial<MCPServerConfig>;
  isReady: boolean;
  output: string;
  /** The Git branch that holds what the person had changed in an earlier download. */
  keptAs?: string;
}> {
  const { owner, repository, branch, subfolder } = partsOf(link);
  const repositoryUrl = repositoryAddress(link);
  onStep('download');
  const { folder: root, envExample, keptAs } = await download(repositoryUrl, branch, folderOf({ owner, repository, branch }), signal);
  const folder = subfolder ? `${root}/${subfolder}` : root;
  const name = subfolder.split('/').pop() || repository;
  const found = await parseRepositoryConfig({ repoPath: folder, repoName: name, owner });
  const config = {
    transport: 'stdio', command: '', args: [],
    ...found.config,
    name,
    rootPath: folder,
    env: { ...found.config?.env, ...variablesIn(envExample) },
    source: { type: 'github', repositoryUrl, ...(subfolder ? { subdirectory: subfolder } : {}) },
  } as Partial<MCPStdioConfig>;
  for (const [step, command] of [['install', config._installCommand], ['build', config._buildCommand]] as const) {
    if (!command?.trim()) continue;
    onStep(step);
    const result = await runRepositoryCommand(step, { folder, command: command.trim(), onOutput, signal });
    if (!result.success) return { config, isReady: false, output: result.output, keptAs };
  }
  return { config, isReady: config.transport !== 'stdio' || Boolean(config.command?.trim()), output: '', keptAs };
}
