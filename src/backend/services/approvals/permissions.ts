// What a person allowed for good with "Always allow here", and how often this computer asks at least.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { currentAccountPrincipal, currentAutomationStarter } from '@/backend/services/accounts/context';
import { mayStartHostProgram, namesOfAdmins } from '@/backend/services/accounts/hostAccess';
import { asksForBrowser } from '@/backend/services/agentPermissions';
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import { LEVELS_TO_CHOOSE, type ApprovalLevel, type Permission, type PermissionsAnswer, type PermissionScope, type PermissionView } from '@/shared/types/approval';
import type { ChatSetup } from '@/shared/types/chatPage';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { flowMayWaitForPerson, type FlowShape } from '@/utils/shared/flowApproval';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { realFolderOf } from './chatPlace';

const log = createLogger('backend/services/approvals/permissions');

interface Stored {
  permissions: Permission[];
  atLeast: ApprovalLevel;
}

/** Whose work goes on right now. An automation works for the person who set it up. */
export const personAtWork = () => currentAccountPrincipal()?.userId ?? currentAutomationStarter() ?? 'workspace-owner';

/** What a file nobody can read stands for: nothing is allowed for good, and this computer asks when it matters. */
const UNREADABLE: Stored = { permissions: [], atLeast: 'matters' };

async function load(): Promise<Stored> {
  const stored = await loadItem<Partial<Stored> | null>(StorageKey.TOOL_PERMISSIONS, null);
  return {
    permissions: Array.isArray(stored?.permissions) ? stored.permissions : [],
    atLeast: LEVELS_TO_CHOOSE.find((level) => level === stored?.atLeast) ?? 'never',
  };
}

const change = (next: (now: Stored) => Stored) =>
  runInWriteChain('tool-permissions', async () => saveItem(StorageKey.TOOL_PERMISSIONS, next(await load().catch((error) => {
    // A file that is only locked still holds what was allowed; a damaged one is written anew.
    if (fileErrorCode(error)) throw error;
    return UNREADABLE;
  }))));

const read = () => load().catch(async (error) => {
  log.error('What was allowed for good cannot be read; FLUJO asks again', error);
  await change((now) => now).catch((failed) => log.error('Could not write the permissions anew', failed));
  return UNREADABLE;
});

/** What counts for one tool in one place: the permissions of the person, and what this computer demands. */
export async function permissionsFor({ app, tool, place }: Pick<PermissionScope, 'app' | 'tool' | 'place'>): Promise<Stored> {
  const { permissions, atLeast } = await read();
  const mine = personAtWork();
  return {
    atLeast,
    permissions: permissions.filter((given) => given.person === mine && given.app === app && given.tool === tool && isDeepStrictEqual(given.place, place)),
  };
}

/** The same kind of action allowed again replaces what was allowed before: the tool may be another one now. */
export async function allowForGood(scope: PermissionScope): Promise<void> {
  const mine = personAtWork();
  const kind = ({ app, tool, reason, only, place }: PermissionScope) => ({ app, tool, reason, only, place });
  const allowed: Permission = { ...scope, id: randomUUID(), person: mine, allowedAt: Date.now() };
  await change((now) => ({
    ...now,
    permissions: [...now.permissions.filter((given) => given.person !== mine || !isDeepStrictEqual(kind(given), kind(scope))), allowed],
  }));
}

/** Takes a permission of this person back. A chat asks again from its next call on. */
export async function takePermissionBack(id: string): Promise<void> {
  const mine = personAtWork();
  await change((now) => ({ ...now, permissions: now.permissions.filter((given) => given.id !== id || given.person !== mine) }));
}

/** What was allowed for one chat ends with it. */
export async function forgetPermissionsOf(chat: string): Promise<void> {
  const isOfChat = ({ place }: Permission) => 'chat' in place && place.chat === chat;
  if ((await read()).permissions.some(isOfChat)) await change((now) => ({ ...now, permissions: now.permissions.filter((given) => !isOfChat(given)) }));
}

/** What was allowed for an app counts for that app when it is called something else, and not for the next one by the old name. */
export async function renameAppInPermissions(from: string, to: string): Promise<void> {
  if (!(await read()).permissions.some(({ app }) => app === from)) return;
  await change((now) => ({ ...now, permissions: now.permissions.map((given) => given.app === from ? { ...given, app: to } : given) }));
}

/** How often this computer asks at least, whatever a chat says. */
export const asksAtLeast = async (): Promise<ApprovalLevel> => (await read()).atLeast;

/** The same as a chat shows it, with who can change it. */
export async function demandOfComputer(): Promise<ChatSetup['atLeast']> {
  const level = await asksAtLeast();
  if (level === 'never') return undefined;
  return await mayStartHostProgram() ? { level, mayChange: true } : { level, mayChange: false, admins: await namesOfAdmins() };
}

/** Whether a run of this flow may stop for a person: the flow says so, or this computer asks in every chat or before the browser. Such a run is saved. */
export const runMayWaitForPerson = async (flow: FlowShape, loadFlow: (id: string) => Promise<FlowShape>): Promise<boolean> =>
  await asksAtLeast() !== 'never' || flowMayWaitForPerson(flow, loadFlow, await asksForBrowser());

export async function setAtLeast(atLeast: ApprovalLevel): Promise<void> {
  await change((now) => ({ ...now, atLeast }));
}

/** The permissions of this person, newest first; with `chat` only the ones that count there. */
export async function permissionsView(chat?: string): Promise<PermissionsAnswer> {
  const [{ permissions, atLeast }, chats, mayChangeAtLeast, names] = await Promise.all([
    read(), openConversationIndex(), mayStartHostProgram(), shownAppNames(),
  ]);
  const mine = personAtWork();
  const root = chat && (chats.get(chat)?.rootConversationId ?? chat);
  const folder = chat && await realFolderOf(chat, root);
  const countsHere = ({ place }: Permission) =>
    !chat || ('folder' in place ? place.folder === folder : !folder && place.chat === root);
  return {
    atLeast,
    mayChangeAtLeast,
    permissions: permissions.filter((given) => given.person === mine && countsHere(given)).sort((a, b) => b.allowedAt - a.allowedAt).flatMap((given): PermissionView[] => {
      const { id, app, tool, reason, only, allowedAt, place } = given;
      const shown = { id, app: app && (names.get(app) ?? app), tool, reason, only, allowedAt };
      if ('folder' in place) return [{ ...shown, place }];
      const title = chats.get(place.chat)?.title;
      return title === undefined ? [] : [{ ...shown, place: { ...place, title } }];
    }),
  };
}
