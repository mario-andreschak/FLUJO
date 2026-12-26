import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import { createLogger } from '@/utils/logger';
import { WorkspaceMutationError, sameFilesystemPath } from '@/utils/workspace';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { hostStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { mcpService } from '@/backend/services/mcp';
import {
  ProjectGitError,
  addProjectWorktree,
  createProjectBranch,
  readProjectGit,
  removeProjectWorktree,
  switchProjectBranch,
  type ProjectGitStatus,
} from '@/backend/services/projects/projectGit';
import {
  addProject,
  bindChatProject,
  isValidConversationId,
  loadProjectState,
  readEffectiveChatBinding,
  removeProject,
  setActiveProject,
} from '@/backend/services/projects/projectStore';
import { assertAgentsCanWorkIn, chatFolderUse, type ChatFolderUse } from '@/backend/services/projects/projectAccess';
import { projectOwning } from '@/backend/services/projects/chatFolder';
import { forgetNextFolder } from '@/backend/execution/flow/chatSetup/changeSetup';
import { tellSetup } from '@/backend/execution/flow/chatSetup/tellSetup';
import { readJsonBody } from '@/utils/http/jsonBody';
import { SharedFreshChecks } from '@/utils/sharedFreshCheck';

const log = createLogger('app/api/projects/route');

/**
 * Projects of the selected workspace and their Git state.
 *
 * GET  ?conversationId=… → every project with its Git state, the project new
 *      chats start in, and — for a conversation — the folder that chat works in.
 *      ?folder=… → only whether agents can work in this folder.
 *      Git runs on this computer, so only people who may use it see its state.
 * POST { action, … }     → add/remove/activate a project, bind a chat to a
 *      project folder, switch/create a branch, or add/remove a worktree. Every
 *      action answers with the refreshed GET payload, and `addWorktree` also
 *      with the folder it made.
 */

interface ProjectGitState {
  git: ProjectGitStatus | null;
  /** There is a repository, but Git could not be read this time. */
  gitFailed?: true;
}

interface ProjectEntry extends ProjectGitState, ChatFolderUse {
  path: string;
  name: string;
}

interface ChatProjectEntry extends ChatFolderUse {
  project: string;
  path: string;
  /** False while the chat still follows the workspace's active project. */
  pinned: boolean;
  git: ProjectGitStatus | null;
}

/** A window asks for the folders in several places at once; Git answers all of them together. */
const gitChecks = new SharedFreshChecks<ProjectGitState>();

async function gitStateOf(dir: string): Promise<ProjectGitState> {
  if (!await mayStartHostProgram()) return { git: null };
  return gitChecks.run(dir, async () => {
    try {
      return { git: await readProjectGit(dir) };
    } catch (error) {
      log.debug(`Could not read Git state of ${dir}`, error);
      return { git: null, gitFailed: true };
    }
  });
}

async function payload(conversationId?: string) {
  const { projects, activeProject } = await loadProjectState();
  const entries: ProjectEntry[] = await Promise.all(projects.map(async project => ({
    path: project,
    name: path.basename(project) || project,
    ...await gitStateOf(project),
    ...await chatFolderUse(project),
  })));

  let chat: ChatProjectEntry | null = null;
  // A subflow chat shows the folder its agents actually use: its root chat's.
  const { stored, binding } = conversationId
    ? await readEffectiveChatBinding(conversationId)
    : { stored: undefined, binding: undefined };
  // A chat bound to a removed project has no folder; it never follows the sidebar.
  const chatProject = binding?.project ?? (stored ? undefined : activeProject);
  const chatPath = binding?.path ?? (stored ? undefined : activeProject);
  if (chatProject && chatPath) {
    const sameAsProject = sameFilesystemPath(chatProject, chatPath);
    const [git, use] = await Promise.all([
      sameAsProject
        ? entries.find(entry => entry.path === chatProject)?.git ?? null
        : gitStateOf(chatPath).then(({ git }) => git),
      chatFolderUse(chatPath),
    ]);
    chat = { project: chatProject, path: chatPath, pinned: Boolean(binding), git, ...use };
  }
  return { projects: entries, activeProject: activeProject ?? null, chat };
}

function errorResponse(error: unknown): NextResponse {
  if (error instanceof ProjectGitError) {
    const status = error.code === 'DIRTY_WORKTREE' || error.code === 'WORKTREE_EXISTS' || error.code === 'GIT_FAILED'
      ? 409
      : 400;
    return NextResponse.json({ error: error.message, code: error.code }, { status });
  }
  if (error instanceof WorkspaceMutationError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.code === 'WORKSPACE_NOT_FOUND' ? 404 : 400 },
    );
  }
  log.error('Project request failed', error);
  return NextResponse.json({ error: 'The project could not be updated.' }, { status: 500 });
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

async function GET_handler(request: NextRequest) {
  const _lock = await assertUnlocked({ toRead: true });
  if (_lock) return _lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const conversationId = request.nextUrl.searchParams.get('conversationId') ?? undefined;
  try {
    const folder = request.nextUrl.searchParams.get('folder');
    if (folder) {
      const { projects } = await loadProjectState();
      const refused = projects.some(project => sameFilesystemPath(project, folder)) ? null : await hostStepRefused();
      return refused ?? NextResponse.json(await chatFolderUse(folder));
    }
    return NextResponse.json(await payload(isValidConversationId(conversationId) ? conversationId : undefined));
  } catch (error) {
    return errorResponse(error);
  }
}

async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const refused = await hostStepRefused();
  if (refused) return refused;

  let body: Record<string, unknown>;
  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const parsed = jsonBody.value;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'A JSON body is required.' }, { status: 400 });
  }

  const conversationId = isValidConversationId(body.conversationId) ? body.conversationId : undefined;
  const folder = stringField(body, 'path');
  let rootsChanged = false;
  let worktree: string | undefined;
  try {
    switch (body.action) {
      case 'add':
        await addProject(folder);
        rootsChanged = true;
        break;
      case 'remove':
        await removeProject(stringField(body, 'project'));
        rootsChanged = true;
        break;
      case 'activate':
        await setActiveProject(stringField(body, 'project'));
        rootsChanged = true;
        break;
      case 'bindChat': {
        if (!conversationId) throw new WorkspaceMutationError('WORKSPACE_INVALID_ROOTS', 'A conversation is required.');
        const project = folder ? await projectOwning(folder) : stringField(body, 'project');
        if (folder) await assertAgentsCanWorkIn(path.resolve(folder));
        await bindChatProject(conversationId, project, folder);
        await forgetNextFolder(conversationId);
        await tellSetup(conversationId);
        break;
      }
      case 'switchBranch':
        await projectOwning(folder);
        await switchProjectBranch(folder!, body.branch);
        break;
      case 'createBranch':
        await projectOwning(folder);
        await createProjectBranch(folder!, body.branch);
        break;
      case 'addWorktree': {
        const project = await projectOwning(folder);
        worktree = await addProjectWorktree(folder!, body.branch, body.createBranch === true);
        if (conversationId) {
          await bindChatProject(conversationId, project, worktree);
          await forgetNextFolder(conversationId);
          await tellSetup(conversationId);
        }
        rootsChanged = true;
        break;
      }
      case 'removeWorktree': {
        await removeProjectWorktree(await projectOwning(folder), stringField(body, 'worktree') ?? '');
        break;
      }
      default:
        return NextResponse.json({ error: 'Unknown project action.' }, { status: 400 });
    }
    if (rootsChanged) mcpService.notifyAllRootsChanged();
    return NextResponse.json({ ...await payload(conversationId), worktree });
  } catch (error) {
    return errorResponse(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
