import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { simpleGit } from 'simple-git';
import { LONG_PATHS } from '@/utils/git/longPaths';
import path from 'path';
import fs from 'fs/promises';
import { createLogger } from '@/utils/logger';
import { v4 as uuidv4 } from 'uuid';
import { processPathLikeArgument } from '@/utils/mcp'
import { isSafeRepoUrl, isSafeBranchName, buildRepoCommand } from '@/utils/git/validation';
import { bringUpToDate, downloadRepository, inTurn, isFlujoAppRepo, placeOfFolder, putNewsInPlace, resolveRepoRoot } from '@/backend/services/mcp/repositoryFolder';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { createNdjsonStreamResponse } from '@/backend/utils/ndjsonStream';
import { runToEnd } from '@/utils/process/runToEnd';
import { withNpmDevDependencies } from '@/utils/mcp/npmEnvironment';
import { canonicalRealpath } from '@/utils/realpath';
import { McpHostInstallationError } from '@/backend/services/mcp/installerEnvironment';
import { assertRepoHostInstallationAllowed, runInstallerCommand, type InstallerSelection } from '@/backend/services/mcp/installerCommand';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/git/route');

// Type definition for command execution options
type CommandExecutionOptions = {
  savePath: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  actionName: string;
  requestId: string;
  installerSelection?: InstallerSelection;
};
// Define a base directory for storing cloned repositories. Resolved from the
// data dir (see utils/paths) so a packaged install (npm/Docker) clones servers
// into the writable data dir; defaults to the app dir, so a git checkout is
// unchanged (<repo>/mcp-servers).
// Workspaces (#406): resolved per call, since mcp-servers/ belongs to the
// SELECTED workspace and a module constant would pin the route to whichever
// workspace happened to load it first.
const reposBaseDir = () => path.join(getWorkspaceDataDir(), 'mcp-servers');

// Ensure the base directory exists
async function ensureReposDir() {
  log.debug('Ensuring repository base directory exists');
  try {
    await fs.access(reposBaseDir());
    log.debug('Repository base directory already exists');
  } catch {
    log.debug('Creating repository base directory');
    await fs.mkdir(reposBaseDir(), { recursive: true });
    log.debug('Repository base directory created successfully');
  }
}

// Result shape for update checks on cloned server repositories
type RepoUpdateStatus = {
  isGitRepo: boolean;
  repoRoot?: string;
  remoteUrl?: string;
  branch?: string;
  localSha?: string;
  remoteSha?: string;
  updateAvailable: boolean;
  hasLocalChanges: boolean;
  dirtyFiles: string[];
  error?: string;
};

// Resolve the ref to compare against: the checked-out branch, or the remote HEAD
// when the clone is in detached-HEAD state (e.g. cloned at a tag/commit).
function remoteRefForBranch(branch: string): string {
  return branch && branch !== 'HEAD' ? `refs/heads/${branch}` : 'HEAD';
}

// Guard (issue 52): never treat a filesystem root ('/', 'C:\', ...) as a server
// repository. Remote server configs used to default rootPath to '/', and running
// clone / update / hard-reset git operations against a filesystem root would be
// catastrophic. A path is a root iff it is its own parent.
function isFilesystemRoot(p: string): boolean {
  const resolved = path.resolve(p);
  return path.dirname(resolved) === resolved;
}

// Check whether a cloned repository is behind its origin. Uses `ls-remote` (a single
// cheap network round-trip) instead of a fetch, so it is safe to run in batches on
// page load. Never throws: failures are reported in the `error` field so a batch
// check degrades per-repository instead of failing wholesale.
async function checkRepoUpdateStatus(savePath: string, requestId: string): Promise<RepoUpdateStatus> {
  const status: RepoUpdateStatus = {
    isGitRepo: false,
    updateAvailable: false,
    hasLocalChanges: false,
    dirtyFiles: []
  };

  if (isFilesystemRoot(savePath)) {
    log.debug(`Path is a filesystem root, refusing update check: ${savePath} [${requestId}]`);
    status.error = 'Path is a filesystem root';
    return status;
  }

  const repoRoot = await resolveRepoRoot(savePath);
  if (!repoRoot) {
    log.debug(`Not inside a git repository: ${savePath} [${requestId}]`);
    return status;
  }
  if (isFlujoAppRepo(repoRoot)) {
    log.debug(`Path resolves to the FLUJO app repository, skipping: ${savePath} [${requestId}]`);
    status.error = 'Path is inside the FLUJO application repository';
    return status;
  }
  status.isGitRepo = true;
  status.repoRoot = repoRoot;

  try {
    const git = simpleGit({ baseDir: repoRoot, config: [LONG_PATHS], timeout: { block: 15000 } });

    const remoteUrl = ((await git.remote(['get-url', 'origin'])) || '').trim();
    if (!remoteUrl) {
      status.error = 'No origin remote configured';
      return status;
    }
    status.remoteUrl = remoteUrl;

    status.localSha = (await git.revparse(['HEAD'])).trim();
    const branch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim();
    status.branch = branch;

    const ref = remoteRefForBranch(branch);
    let lsRemote = await git.listRemote(['origin', ref]);
    if (!lsRemote.trim() && ref !== 'HEAD') {
      // Branch no longer exists on the remote (renamed default branch etc.) - fall
      // back to the remote HEAD so the user can still update onto the new default.
      log.debug(`Remote ref ${ref} not found, falling back to HEAD [${requestId}]`);
      lsRemote = await git.listRemote(['origin', 'HEAD']);
    }
    const remoteSha = lsRemote.trim().split('\n')[0]?.split(/\s+/)[0] || '';
    if (!remoteSha) {
      status.error = `Could not resolve remote ref ${ref}`;
      return status;
    }
    status.remoteSha = remoteSha;
    status.updateAvailable = remoteSha !== status.localSha;

    // Tracked-file modifications only: untracked files (like a user-created .env)
    // survive the update, so they are not a reason to warn.
    const porcelain = await git.raw(['status', '--porcelain', '--untracked-files=no']);
    status.dirtyFiles = porcelain
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => line.replace(/^\S+\s+/, ''));
    status.hasLocalChanges = status.dirtyFiles.length > 0;

    return status;
  } catch (error) {
    log.warn(`Update check failed for ${savePath} [${requestId}]`, error);
    status.error = error instanceof Error ? error.message : 'Unknown error';
    return status;
  }
}

/** The Run action: a program that is still running after ten seconds counts as started. */
async function executeCommandInRepo({ savePath, command, args, actionName, requestId, env }: CommandExecutionOptions) {
  if (!savePath) {
    log.error(`Missing repository path [${requestId}]`);
    return NextResponse.json({ error: 'Missing repository path' }, { status: 400 });
  }

  try {
    await fs.access(savePath);
    const finalCommand = buildRepoCommand(command || '', args);
    log.info(`Executing ${actionName} command: ${finalCommand} in ${savePath} [${requestId}]`);
    const result = await runToEnd(finalCommand, { cwd: savePath, env: withNpmDevDependencies(process.env, env), timeoutMs: 10_000 });
    if (result.timedOut) {
      return NextResponse.json({
        success: true, path: savePath, relativePath: savePath,
        [`${actionName}Command`]: finalCommand, timedOut: true,
        commandOutput: `${result.output}Command timed out after 10 seconds. This is expected for MCP servers that start successfully.`,
      });
    }
    if (result.code !== 0) {
      return NextResponse.json({
        error: `Failed to ${actionName.toLowerCase()} repository: Command exited with code ${result.code}`,
        path: savePath, relativePath: savePath, [`${actionName}Command`]: finalCommand, commandOutput: result.output,
      }, { status: 500 });
    }
    return NextResponse.json({
      success: true, path: savePath, relativePath: savePath,
      [`${actionName}Command`]: finalCommand, commandOutput: result.output,
    });
  } catch (error) {
    log.error(`Repository ${actionName.toLowerCase()} error [${requestId}]`, error);
    return NextResponse.json({
      error: `Failed to ${actionName.toLowerCase()} repository: ${error instanceof Error ? error.message : 'Unknown error'}`,
    }, { status: 500 });
  }
}

/**
 * Install and Build: the command runs in its own process and its output reaches the browser as it arrives (#65). It
 * has no time limit; the person ends it by leaving or with Cancel, which closes the request.
 */
function streamCommandInRepo(
  { savePath, command, args, actionName, requestId, env, installerSelection }: CommandExecutionOptions,
  request: NextRequest
): Response {
  return createNdjsonStreamResponse(async (emit, signal) => {
    if (!savePath) {
      log.error(`Missing repository path [${requestId}]`);
      emit({ type: 'result', success: false, error: 'Missing repository path', commandOutput: 'Missing repository path' });
      return;
    }

    try {
      await fs.access(savePath);
    } catch {
      const message = `Directory does not exist: ${savePath}`;
      log.error(`${message} [${requestId}]`);
      emit({ type: 'result', success: false, error: message, commandOutput: message });
      return;
    }

    // Build the final command exactly as executeCommandInRepo does (shared helper:
    // base command un-quoted, each arg shell-quoted as one literal token).
    const finalCommand = buildRepoCommand(command || '', args);

    log.info(`Streaming ${actionName} command: ${finalCommand} in ${savePath} [${requestId}]`);
    emit({ type: 'status', phase: 'running', message: `Executing: ${finalCommand}\n` });

    let commandOutput = '';
    const write = (data: string, type: 'stdout' | 'stderr') => {
      commandOutput += data;
      emit({ type, data });
    };
    try {
      const code = await runInstallerCommand(finalCommand, { folder: savePath, env, selection: installerSelection, signal, onOutput: write });
      emit({ type: 'result', success: code === 0, error: code === 0 ? undefined : `Command failed: ${finalCommand} (exit code ${code})`, commandOutput });
    } catch (error) {
      if (signal.aborted) return;
      const reason = error instanceof Error ? error.message : String(error);
      log.error(`${actionName} command failed [${requestId}]`, error);
      emit({ type: 'result', success: false, error: reason, commandOutput: `${commandOutput}\n${reason}` });
    }
  }, { signal: request.signal });
}

async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const requestId = uuidv4();
  log.info(`Received new request [RequestID: ${requestId}]`);
  
  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const requestBody = jsonBody.value;
    const { action, repoUrl, savePath, branch, buildCommand, installCommand, runCommand, env} = requestBody;
    
    log.debug(`Request parameters [${requestId}]`, { 
      action, 
      repoUrl, 
      savePath, 
      branch, 
      buildCommand, 
      installCommand,
      runCommand,
    });

    if (!action) {
      log.error(`Missing action parameter [${requestId}]`);
      return NextResponse.json({ error: 'Missing action parameter' }, { status: 400 });
    }

    if (['install', 'installStream', 'build', 'buildStream'].includes(action)) {
      try {
        await assertRepoHostInstallationAllowed(savePath, requestBody);
      } catch (error) {
        if (!(error instanceof McpHostInstallationError)) throw error;
        return NextResponse.json(refusalOf(error), { status: 403 });
      }
    }

    await ensureReposDir();
    log.info(`Executing action: ${action} [${requestId}]`);

    switch (action) {
      
      case 'exists': {
        log.info(`Starting exists action [${requestId}]`);
        if (!savePath) {
          log.error(`Missing save path [${requestId}]`);
          return NextResponse.json({ error: 'Missing save path' }, { status: 400 });
        }

        try {
          // Check if directory exists
          log.debug(`Checking if path exists: ${savePath} [${requestId}]`);
          let exists = false;
          try {
            await fs.access(savePath);
            exists = true;
            log.debug(`Path exists: ${savePath} [${requestId}]`);
          } catch {
            log.debug(`Path does not exist: ${savePath} [${requestId}]`);
          }

          log.info(`Returning exists response: ${exists} [${requestId}]`);
          return NextResponse.json({
            success: true,
            exists
          });
        } catch (error) {
          log.error(`Error checking if path exists [${requestId}]`, error);
          return NextResponse.json({ 
            error: `Failed to check if path exists: ${error instanceof Error ? error.message : 'Unknown error'}` 
          }, { status: 500 });
        }
      }

      case 'run': {
        log.info(`Starting run action [${requestId}]`);
        const runCommand = requestBody.runCommand;
        const args = requestBody.args;
        
        // Log arguments if provided
        if (args && args.length > 0) {
          log.debug(`Run command arguments [${requestId}]:`, args);
        }
        
        return executeCommandInRepo({
          savePath,
          command: runCommand,
          args,
          env,
          actionName: 'Run',
          requestId
        });
      }
      
      case 'install':
      case 'installStream': {
        log.info(`Starting ${action} action [${requestId}]`);
        return streamCommandInRepo({
          savePath,
          command: installCommand,
          env,
          installerSelection: requestBody,
          actionName: 'Install',
          requestId
        }, request);
      }
      case 'clone': {
        log.info(`Starting clone action [${requestId}]`);
        if (!repoUrl) {
          log.error(`Missing repository URL [${requestId}]`);
          return NextResponse.json({ error: 'Missing repository URL' }, { status: 400 });
        }

        if (!savePath) {
          log.error(`Missing save path [${requestId}]`);
          return NextResponse.json({ error: 'Missing save path' }, { status: 400 });
        }

        if (isFilesystemRoot(savePath)) {
          log.error(`Refusing to clone into a filesystem root: ${savePath} [${requestId}]`);
          return NextResponse.json({ error: 'Refusing to clone into a filesystem root' }, { status: 400 });
        }

        if (!isSafeRepoUrl(repoUrl)) {
          log.error(`Rejected unsafe repository URL [${requestId}]`, { repoUrl });
          return NextResponse.json({
            error: 'Invalid repository URL. Only http(s)://, git://, ssh:// or user@host:path remotes are supported.'
          }, { status: 400 });
        }

        if (branch !== undefined && branch !== null && branch !== '' && !isSafeBranchName(branch)) {
          log.error(`Rejected unsafe branch name [${requestId}]`, { branch });
          return NextResponse.json({ error: 'Invalid branch name' }, { status: 400 });
        }

        try {
          log.info(`Downloading ${repoUrl} to ${savePath} [${requestId}]`);
          const { folder, news } = await downloadRepository(repoUrl, savePath, branch || undefined);
          const keptAs = news && (await inTurn(await canonicalRealpath(folder), () => putNewsInPlace(folder, news))).keptAs;

          // Get .env.example if it exists
          log.debug(`Checking for .env.example [${requestId}]`);
          let envExample = null;
          try {
            const envExamplePath = path.join(folder, '.env.example');
            log.debug(`Reading .env.example from: ${envExamplePath} [${requestId}]`);
            envExample = await fs.readFile(envExamplePath, 'utf-8');
            log.debug(`.env.example found [${requestId}]`, { 
              length: envExample.length 
            });
          } catch (err) {
            log.debug(`No .env.example found [${requestId}]`, err);
            // No .env.example, which is fine
          }
          
          // Return success with repository info
          log.debug(`Preparing successful response [${requestId}]`);
          const response = {
            success: true,
            path: folder,
            relativePath: folder,
            envExample,
            keptAs
          };
          log.info(`Returning successful response [${requestId}]`, { 
            success: response.success,
            path: response.path,
            relativePath: response.relativePath
          });
          return NextResponse.json(response);
        } catch (error) {
          log.error(`Git clone error [${requestId}]`, error);
          return NextResponse.json({ 
            error: `Failed to clone repository: ${error instanceof Error ? error.message : 'Unknown error'}` 
          }, { status: 500 });
        }
      }
      
      case 'build':
      case 'buildStream': {
        log.info(`Starting ${action} action [${requestId}]`);
        return streamCommandInRepo({
          savePath,
          command: buildCommand || '',
          env,
          installerSelection: requestBody,
          actionName: 'Build',
          requestId
        }, request);
      }
      
      case 'readFile': {
        log.info(`Starting readFile action [${requestId}]`);
        if (!savePath) {
          log.error(`Missing file path [${requestId}]`);
          return NextResponse.json({ error: 'Missing file path' }, { status: 400 });
        }

        // Determine if the savePath is absolute or relative
        const isAbsolutePath = path.isAbsolute(savePath);
        
        // Construct the full path - if savePath is absolute, use it directly; otherwise join with base dir
        const fullFilePath = isAbsolutePath ? savePath : path.join(reposBaseDir(), savePath);
        log.debug(`Constructed full file path: ${fullFilePath} [${requestId}] (path is ${isAbsolutePath ? 'absolute' : 'relative'})`);
        
        try {
          // Read directly so an existence preflight cannot become stale.
          const content = await fs.readFile(fullFilePath, 'utf-8');
          log.debug(`File content read successfully [${requestId}]`, {
            contentLength: content.length,
            contentPreview: content.substring(0, 200) + (content.length > 200 ? '...' : '')
          });
          
          log.info(`Returning successful response for readFile [${requestId}]`);
          return NextResponse.json({
            success: true,
            path: fullFilePath,
            relativePath: savePath,
            content
          });
        } catch (error) {
          log.error(`File read error [${requestId}]`, error);
          return NextResponse.json({ 
            error: `Failed to read file: ${error instanceof Error ? error.message : 'Unknown error'}` 
          }, { status: 500 });
        }
      }
      
      case 'listDir': {
        log.info(`Starting listDir action [${requestId}]`);
        if (!savePath) {
          log.error(`Missing directory path [${requestId}]`);
          return NextResponse.json({ error: 'Missing directory path' }, { status: 400 });
        }
        
        try {
          log.debug(`Reading directory: ${savePath} [${requestId}]`);
          const entries = await fs.readdir(savePath, { withFileTypes: true });
          
          // Map entries to objects with name and type properties
          const items = entries.map(entry => ({
            name: entry.name,
            type: entry.isDirectory() ? 'directory' : 'file',
            isHidden: entry.name.startsWith('.') // Identify hidden files/directories
          }));
          
          log.debug(`Found ${items.length} items in directory [${requestId}]`);
          log.info(`Returning successful response for listDir [${requestId}]`);
          return NextResponse.json({
            success: true,
            path: savePath,
            items: items
          });
        } catch (error) {
          log.error(`Failed to list directory contents [${requestId}]`, error);
          return NextResponse.json({ 
            error: `Failed to list directory contents: ${error instanceof Error ? error.message : 'Unknown error'}` 
          }, { status: 500 });
        }
      }
      
      case 'list': {
        log.info(`Starting list action [${requestId}]`);
        try {
          log.debug(`Reading directory: ${reposBaseDir()} [${requestId}]`);
          const entries = await fs.readdir(reposBaseDir(), { withFileTypes: true });
          const directories = entries
            .filter(entry => entry.isDirectory())
            .map(dir => dir.name);
          
          log.debug(`Found ${directories.length} repositories [${requestId}]`, directories);
          log.info(`Returning successful response for list [${requestId}]`);
          return NextResponse.json({
            success: true,
            repositories: directories
          });
        } catch (error) {
          log.error(`Failed to list repositories [${requestId}]`, error);
          return NextResponse.json({ 
            error: `Failed to list repositories: ${error instanceof Error ? error.message : 'Unknown error'}` 
          }, { status: 500 });
        }
      }
      
      case 'checkUpdates': {
        log.info(`Starting checkUpdates action [${requestId}]`);
        if (!savePath) {
          log.error(`Missing repository path [${requestId}]`);
          return NextResponse.json({ error: 'Missing repository path' }, { status: 400 });
        }

        const status = await checkRepoUpdateStatus(savePath, requestId);
        log.info(`Update check for ${savePath}: updateAvailable=${status.updateAvailable} [${requestId}]`);
        return NextResponse.json({ success: true, ...status });
      }

      case 'checkUpdatesBatch': {
        log.info(`Starting checkUpdatesBatch action [${requestId}]`);
        const paths = requestBody.paths;
        if (!Array.isArray(paths) || paths.length === 0) {
          log.error(`Missing or empty paths array [${requestId}]`);
          return NextResponse.json({ error: 'Missing paths array' }, { status: 400 });
        }

        const validPaths = paths.filter((p): p is string => typeof p === 'string' && p.trim() !== '');
        const entries = await Promise.all(
          validPaths.map(async (p) => [p, await checkRepoUpdateStatus(await placeOfFolder(p), requestId)] as const)
        );
        const results = Object.fromEntries(entries);
        log.info(`Batch update check completed for ${validPaths.length} repositories [${requestId}]`);
        return NextResponse.json({ success: true, results });
      }

      case 'pullUpdates': {
        log.info(`Starting pullUpdates action [${requestId}]`);
        if (!savePath) {
          log.error(`Missing repository path [${requestId}]`);
          return NextResponse.json({ error: 'Missing repository path' }, { status: 400 });
        }

        if (isFilesystemRoot(savePath)) {
          log.error(`Refusing to update a filesystem root: ${savePath} [${requestId}]`);
          return NextResponse.json({ error: 'Refusing to run git operations on a filesystem root' }, { status: 400 });
        }

        const repoRoot = await resolveRepoRoot(savePath);
        if (!repoRoot) {
          log.error(`Not a git repository: ${savePath} [${requestId}]`);
          return NextResponse.json({ error: 'Not a git repository' }, { status: 400 });
        }
        if (isFlujoAppRepo(repoRoot)) {
          log.error(`Refusing to update the FLUJO app repository via ${savePath} [${requestId}]`);
          return NextResponse.json({ error: 'Refusing to update the FLUJO application repository' }, { status: 400 });
        }

        try {
          const { oldSha, newSha, keptAs } = await bringUpToDate(repoRoot);
          log.info(`Repository updated ${oldSha} -> ${newSha} [${requestId}]`);
          return NextResponse.json({
            success: true,
            repoRoot,
            oldSha,
            newSha,
            updated: oldSha !== newSha,
            keptAs
          });
        } catch (error) {
          log.error(`Pull updates failed for ${savePath} [${requestId}]`, error);
          return NextResponse.json({
            error: `Failed to pull updates: ${error instanceof Error ? error.message : 'Unknown error'}`
          }, { status: 500 });
        }
      }

      default:
        log.error(`Invalid action: ${action} [${requestId}]`);
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }
  } catch (error) {
    log.error(`Git API Error [${requestId}]`, error);
    return NextResponse.json({ 
      error: `Internal server error: ${error instanceof Error ? error.message : 'Unknown error'}` 
    }, { status: 500 });
  }
}


// Workspaces (#406): clones land in the selected workspace's mcp-servers/.
export const POST = withWorkspaceRoute(POST_handler);
