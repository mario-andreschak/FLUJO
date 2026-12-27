import path from 'node:path';
import { z } from 'zod';
import type { AccountsFile } from '@/shared/types/accounts';
import { createLogger } from '@/utils/logger';
import { writePrivateFile } from '@/utils/privateFile';
import { getCurrentWorkspace } from '@/utils/workspace';
import { activeUser } from './access';
import { currentAccountPrincipal, currentStarter } from './context';
import { accountsDirectory, appendAudit, inFileTurn, loadAccountsForWork, loadAccountsState, readPrivateJson } from './store';

const log = createLogger('backend/services/accounts/appsForEverybody');

/**
 * Which apps that reach the whole computer an admin opened for everybody in a
 * workspace, and who asked for one. It is no part of the app's own settings,
 * which everybody in the workspace may change, and holds only while the
 * workspace belongs to the same person or team.
 */
const entrySchema = z.object({
  openedBy: z.string().optional(),
  openedAt: z.number().optional(),
  askedBy: z.string().optional(),
  answered: z.boolean().optional(),
});
const fileSchema = z.object({
  workspaces: z.record(z.string(), z.object({ owner: z.string(), apps: z.record(z.string(), entrySchema) })),
});
type AppEntry = z.infer<typeof entrySchema>;
type AppsFile = z.infer<typeof fileSchema>;

const filePath = () => path.join(accountsDirectory(), 'apps-for-everybody.json');

function ownerOf(accounts: AccountsFile, workspace: string): string {
  const owner = Object.hasOwn(accounts.workspaces, workspace) ? accounts.workspaces[workspace] : undefined;
  return owner ? `${owner.ownerType}:${owner.ownerId}:${owner.assignedAt}` : 'nobody';
}

async function readFile(): Promise<AppsFile> {
  try {
    return fileSchema.parse(await readPrivateJson(filePath()));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('No app counts as opened for everybody: the list could not be read.', error);
    return { workspaces: {} };
  }
}

const entryIn = (file: AppsFile, owner: string, app: string): AppEntry | undefined => {
  const workspace = file.workspaces[getCurrentWorkspace()];
  return workspace?.owner === owner ? workspace.apps[app] : undefined;
};

/** What was decided about one app in this workspace; nothing while only one person uses this FLUJO. */
export async function appForEverybody(app: string): Promise<AppEntry | undefined> {
  const state = await loadAccountsForWork();
  return state.mode === 'on' ? entryIn(await readFile(), ownerOf(state.accounts, getCurrentWorkspace()), app) : undefined;
}

function change(accounts: AccountsFile, app: string, next: (now: AppEntry) => AppEntry): Promise<void> {
  const name = getCurrentWorkspace();
  const owner = ownerOf(accounts, name);
  return inFileTurn(filePath(), async () => {
    const file = await readFile();
    const apps = file.workspaces[name]?.owner === owner ? file.workspaces[name].apps : {};
    const workspaces = { ...file.workspaces, [name]: { owner, apps: { ...apps, [app]: next(apps[app] ?? {}) } } };
    await writePrivateFile(filePath(), `${JSON.stringify({ workspaces }, null, 2)}\n`, 'apps-for-everybody');
  });
}

/** The admin behind this request, or nothing for everybody else. */
export async function currentAdmin(now = Date.now()): Promise<string | undefined> {
  const state = await loadAccountsState();
  const user = state.mode === 'on' ? activeUser(state.accounts, currentAccountPrincipal(), now) : null;
  return user?.role === 'admin' ? user.id : undefined;
}

/** Opens an app for everybody in this workspace, or takes that back. False for anybody who is no admin. */
export async function openAppForEverybody(app: string, isOpen: boolean): Promise<boolean> {
  const admin = await currentAdmin();
  const state = await loadAccountsState();
  if (!admin || state.mode !== 'on') return false;
  await change(state.accounts, app, ({ askedBy }) => ({
    ...(askedBy ? { askedBy } : {}), answered: true, ...(isOpen ? { openedBy: admin, openedAt: Date.now() } : {}),
  }));
  await appendAudit({
    action: isOpen ? 'app-opened' : 'app-closed', actorUserId: admin,
    target: { type: 'workspace', id: getCurrentWorkspace() }, detail: { app },
  });
  return true;
}

/** Puts away that somebody asked for an app. */
export async function answerAskedApp(app: string): Promise<boolean> {
  const state = await loadAccountsState();
  if (!await currentAdmin() || state.mode !== 'on') return false;
  await change(state.accounts, app, now => ({ ...now, answered: true }));
  return true;
}

/** Remembers the first person who wanted an app they may not use, so an admin sees it once. */
export async function rememberAskedApp(app: string): Promise<void> {
  const state = await loadAccountsState();
  const person = currentStarter();
  if (state.mode !== 'on' || !person || (await appForEverybody(app))?.askedBy) return;
  await change(state.accounts, app, now => ({ ...now, askedBy: now.askedBy ?? person }));
}

/** Whether the workspace belongs to a team, whose people share its apps. It counts as one while nobody can say whose it is. */
export async function isTeamWorkspace(): Promise<boolean> {
  const state = await loadAccountsForWork();
  return state.mode === 'on' ? ownerOf(state.accounts, getCurrentWorkspace()).startsWith('team:') : state.mode === 'damaged';
}

/** The name an admin knows a person by. */
export async function nameOfPerson(userId: string | undefined): Promise<string | undefined> {
  const state = await loadAccountsForWork();
  return state.mode === 'on' ? state.accounts.users.find(user => user.id === userId)?.displayName : undefined;
}
