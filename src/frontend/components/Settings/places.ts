import type { TranslationKey } from '@/frontend/i18n';
import { SERVER_VALUES } from '@/shared/runtimeEnvironment';
import { findPlaces } from './searching';
import { SEARCH_WORDS, splitWords } from './searchWords';

export const GROUPS = [
  { id: 'general', title: 'settings.group.general' },
  { id: 'notifications', title: 'settings.group.notifications' },
  { id: 'access', title: 'settings.group.access' },
  { id: 'storage', title: 'settings.group.storage' },
  { id: 'people', title: 'settings.group.people' },
  { id: 'running', title: 'settings.group.running' },
] as const satisfies readonly { id: string; title: TranslationKey }[];

export type GroupId = typeof GROUPS[number]['id'];

export interface SettingsPlace {
  /** Its place in the address: `/settings?section=<id>`. */
  id: string;
  group: GroupId;
  title: TranslationKey;
  description?: TranslationKey;
  /** What stands in it, in the words of the page. The search finds it by these, and by `SEARCH_WORDS`. */
  labels?: readonly TranslationKey[];
  /** Names no language changes. */
  names?: readonly string[];
  /** What it changes belongs to the person alone, so everybody may. */
  isPersonal?: true;
  /** Without this right nothing in it can be read. */
  needs?: 'admin' | 'host' | 'installation';
}

export const PLACES = [
  {
    id: 'appearance',
    group: 'general',
    title: 'settings.section.theme',
    labels: ['settings.theme.aria', 'settings.theme.dark', 'settings.theme.landscape', 'settings.shownWork', 'language.title'],
    isPersonal: true,
  },
  {
    id: 'updates',
    group: 'general',
    title: 'settings.section.updates',
    labels: ['settings.version.say', 'settings.version.before', 'newVersion.renew'],
    needs: 'installation',
  },
  {
    id: 'chatNotes',
    group: 'notifications',
    title: 'settings.section.notifications',
    labels: ['settings.notifications.chats', 'settings.notifications.sound', 'phone.tell', 'phone.list'],
    isPersonal: true,
  },
  {
    id: 'speech',
    group: 'notifications',
    title: 'settings.section.speech',
    labels: ['settings.speech.enable', 'settings.speech.transcriptionModel', 'settings.speech.language'],
  },
  {
    id: 'approvals',
    group: 'access',
    title: 'settings.section.approvals',
    description: 'settings.section.approvalsDescription',
    labels: ['chat.box.level.ask', 'chat.box.level.matters', 'chat.box.level.never', 'chat.card.alwaysAllow'],
  },
  {
    id: 'folderAccess',
    group: 'access',
    title: 'settings.section.folderAccess',
    labels: ['settings.folderAccess.label', 'settings.appViews.ask', 'settings.modelAccess.quickLabel', 'settings.modelAccess.directLabel'],
  },
  {
    id: 'network',
    group: 'access',
    title: 'settings.section.network',
    labels: ['settings.network.aria', 'settings.network.localNetwork', 'settings.network.public', 'settings.network.appViewAddress'],
    needs: 'installation',
  },
  {
    id: 'websites',
    group: 'access',
    title: 'settings.section.websites',
    description: 'settings.section.websitesDescription',
    labels: ['websites.allowed', 'websites.turnedAway'],
    needs: 'admin',
  },
  {
    id: 'encryption',
    group: 'access',
    title: 'settings.section.encryption',
    labels: ['settings.encryption.changeTitle', 'settings.systemKey.recoveryTitle', 'settings.migration.title'],
  },
  {
    id: 'privacy',
    group: 'access',
    title: 'settings.section.privacy',
    labels: ['settings.privacy.shareLabel', 'settings.privacy.shareDescription'],
    needs: 'installation',
  },
  {
    id: 'dataFolder',
    group: 'storage',
    title: 'dataFolder.title',
    description: 'dataFolder.help',
    labels: ['dataFolder.move', 'dataFolder.goBack'],
    names: ['FLUJO_DATA_DIR'],
    needs: 'installation',
  },
  {
    id: 'storageUsage',
    group: 'storage',
    title: 'settings.storageUsage.title',
    description: 'settings.storageUsage.help',
    labels: ['settings.storageUsage.tidy', 'settings.storageUsage.free'],
  },
  {
    id: 'fileStates',
    group: 'storage',
    title: 'settings.fileStates.title',
    description: 'settings.fileStates.help',
    labels: ['settings.fileStates.delete'],
  },
  {
    id: 'backup',
    group: 'storage',
    title: 'settings.backup.create',
    labels: ['settings.backup.title'],
    needs: 'admin',
  },
  {
    id: 'restore',
    group: 'storage',
    title: 'settings.backup.restore',
    labels: ['settings.backup.title', 'settings.backup.selectFile'],
    needs: 'admin',
  },
  {
    id: 'bringIn',
    group: 'storage',
    title: 'bringIn.title',
    description: 'bringIn.settings.description',
    names: ['Claude Code', 'Codex', 'ChatGPT', 'OpenAI', 'Anthropic'],
  },
  {
    id: 'transfer',
    group: 'storage',
    title: 'settings.section.transfer',
    description: 'settings.section.transferHelp',
    labels: ['settings.credentialTransfer.title', 'settings.personaRecovery.title'],
    needs: 'admin',
  },
  {
    id: 'users',
    group: 'people',
    title: 'settings.section.users',
    labels: ['settings.users.people.title', 'settings.users.teams.title', 'settings.users.tokens.title', 'settings.users.password'],
    isPersonal: true,
  },
  {
    id: 'afterRestart',
    group: 'running',
    title: 'settings.section.afterRestart',
    labels: ['settings.afterRestart.goOn'],
  },
  {
    id: 'keepAwake',
    group: 'running',
    title: 'settings.section.keepAwake',
    labels: ['settings.keepAwake.label'],
    needs: 'installation',
  },
  {
    id: 'agentCapacity',
    group: 'running',
    title: 'settings.section.agentCapacity',
    description: 'settings.section.agentCapacityDescription',
    labels: ['settings.agentCapacity.workflowSize', 'settings.agentCapacity.maxRuns', 'settings.agentCapacity.maxHelpers'],
    needs: 'installation',
  },
  {
    id: 'mcpStartup',
    group: 'running',
    title: 'settings.appsKeptReady.title',
    description: 'settings.appsKeptReady.help',
  },
  {
    id: 'limits',
    group: 'running',
    title: 'settings.section.limits',
    labels: ['settings.limits.toolResultLimit'],
  },
  {
    id: 'monthAmount',
    group: 'running',
    title: 'settings.section.month',
    labels: ['settings.month.amount', 'settings.month.pauses'],
    needs: 'admin',
  },
  {
    id: 'ultrateam',
    group: 'running',
    title: 'settings.section.ultrateam',
    labels: ['ultrateam.settings.allow', 'ultrateam.fleet.connection'],
    needs: 'host',
  },
  {
    id: 'globalEnv',
    group: 'running',
    title: 'settings.section.globalEnv',
    description: 'settings.globalEnv.description',
  },
  {
    id: 'address',
    group: 'running',
    title: 'settings.section.address',
    labels: ['settings.address.port'],
    names: ['FLUJO_PORT'],
    needs: 'installation',
  },
  {
    id: 'runtimeEnv',
    group: 'running',
    title: 'settings.section.runtimeEnv',
    labels: ['settings.runtimeEnv.open', ...SERVER_VALUES.map(({ name }) => `settings.start.${name}` as const)],
    names: SERVER_VALUES.map(({ name }) => name),
    needs: 'installation',
  },
] as const satisfies readonly SettingsPlace[];

export type PlaceId = typeof PLACES[number]['id'];

/** What people look for here although it stands somewhere else. */
export const ELSEWHERE = [
  { id: 'tour', title: 'settings.elsewhere.tour', href: '/docs#tour' },
  { id: 'problem', title: 'help.problem', href: '/docs#problem' },
  { id: 'models', title: 'settings.elsewhere.models', href: '/models' },
  { id: 'apps', title: 'settings.elsewhere.apps', href: '/mcp' },
  { id: 'phone', title: 'phone.title', href: '/phone' },
  { id: 'agents', title: 'frame.agents', href: '/flows' },
  { id: 'allAgents', title: 'allAgents.title', href: '/personas' },
  { id: 'automations', title: 'frame.automations', href: '/automation/triggers' },
  { id: 'usage', title: 'settings.elsewhere.usage', href: '/statistics' },
] as const satisfies readonly { id: string; title: TranslationKey; href: string }[];

/** Where the sections of earlier versions stand now, so that links to them keep working. */
const EARLIER: Readonly<Record<string, string>> = {
  theme: 'appearance',
  language: 'appearance',
  modelAccess: 'folderAccess',
  chatFiles: 'limits',
  experimental: 'limits',
};

export interface Place {
  group: GroupId;
  section?: string;
}

/** The section a name comes closest to that was never one, such as `globalVariables`. */
function meantBy(name: string) {
  const words = name.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  const { items, isNearest } = findPlaces(words, PLACES.map(item => ({ item, words: { title: '', about: '', also: '', everywhere: SEARCH_WORDS[item.id].map(splitWords) } })));
  return isNearest ? undefined : items.at(0);
}

/** What an address opens. Without a section, or with one that says nothing, it opens the first group. */
export function placeOf(address: string | null): Place {
  if (address === null) return { group: 'general' };
  const id = EARLIER[address] ?? address;
  const group = GROUPS.find((one) => one.id === id);
  if (group) return { group: group.id };
  const section = PLACES.find((candidate) => candidate.id === id) ?? meantBy(id);
  return section ? { group: section.group, section: section.id } : { group: 'general' };
}
