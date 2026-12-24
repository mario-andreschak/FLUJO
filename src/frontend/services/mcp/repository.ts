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

function partsOf(repositoryUrl: string): { owner: string; repository: string } {
  const [owner = '', repository = ''] = new URL(repositoryUrl).pathname.split('/').filter(Boolean);
  if (!owner || !repository) throw new Error(repositoryUrl);
  return { owner, repository: repository.replace(/\.git$/i, '') };
}

async function download(repositoryUrl: string, folder: string, signal?: AbortSignal): Promise<{ folder: string; envExample: string }> {
  const response = await askGit({ action: 'clone', repoUrl: `${repositoryUrl}.git`, savePath: folder }, signal);
  const answer = await response.json() as { error?: string; relativePath?: string; envExample?: string };
  if (!answer.relativePath) throw new Error(answer.error || repositoryUrl);
  return { folder: answer.relativePath.replace(/\\/g, '/'), envExample: answer.envExample ?? '' };
}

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
}): Promise<{ config: Partial<MCPServerConfig>; isReady: boolean; output: string }> {
  const { owner, repository } = partsOf(link);
  const repositoryUrl = `https://github.com/${owner}/${repository}`;
  onStep('download');
  const { folder, envExample } = await download(repositoryUrl, `${SERVER_DIR_PREFIX}/${owner}-${repository}`, signal);
  const found = await parseRepositoryConfig({ repoPath: folder, repoName: repository, owner });
  const config = {
    transport: 'stdio', command: '', args: [],
    ...found.config,
    name: repository,
    rootPath: folder,
    env: { ...found.config?.env, ...variablesIn(envExample) },
    source: { type: 'github', repositoryUrl },
  } as Partial<MCPStdioConfig>;
  for (const [step, command] of [['install', config._installCommand], ['build', config._buildCommand]] as const) {
    if (!command?.trim()) continue;
    onStep(step);
    const result = await runRepositoryCommand(step, { folder, command: command.trim(), onOutput, signal });
    if (!result.success) return { config, isReady: false, output: result.output };
  }
  return { config, isReady: config.transport !== 'stdio' || Boolean(config.command?.trim()), output: '' };
}
