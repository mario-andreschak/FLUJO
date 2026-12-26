import type { ComponentType } from 'react';
import type { TranslationKey } from '@/frontend/i18n';
import { SERVER_VALUES } from '@/shared/runtimeEnvironment';
import AccessSettings from './AccessSettings';
import AddressSettings from './AddressSettings';
import AfterRestartSettings from './AfterRestartSettings';
import AgentCapacitySettings from './AgentCapacitySettings';
import AppearanceSettings from './AppearanceSettings';
import ApprovalSettings from './ApprovalSettings';
import AppsKeptReadySettings from './AppsKeptReadySettings';
import BringInSettings from './BringInSettings';
import CreateBackupSettings from './CreateBackupSettings';
import DataFolderSettings from './DataFolderSettings';
import EncryptionSettings from './EncryptionSettings';
import FileStatesSettings from './FileStatesSettings';
import GlobalEnvSettings from './GlobalEnvSettings';
import KeepAwakeSettings from './KeepAwakeSettings';
import LimitSettings from './LimitSettings';
import MonthAmountSettings from './MonthAmountSettings';
import NetworkExposureSettings from './NetworkExposureSettings';
import NotificationSettings from './NotificationSettings';
import RestoreBackupSettings from './RestoreBackupSettings';
import RuntimeEnvironmentSettings from './RuntimeEnvironmentSettings';
import type { Matcher } from './searching';
import SpeechRecognitionSettings from './SpeechRecognitionSettings';
import StorageUsageSettings from './StorageUsageSettings';
import TransferSettings from './TransferSettings';
import UltrateamSettings from './UltrateamSettings';
import UpdateSettings from './UpdateSettings';
import UsageSignalSettings from './UsageSignalSettings';
import UserAccountsSettings from './UserAccountsSettings';

export const GROUPS = [
  { id: 'general', title: 'settings.group.general' },
  { id: 'notifications', title: 'settings.group.notifications' },
  { id: 'access', title: 'settings.group.access' },
  { id: 'storage', title: 'settings.group.storage' },
  { id: 'people', title: 'settings.group.people' },
  { id: 'running', title: 'settings.group.running' },
] as const satisfies readonly { id: string; title: TranslationKey }[];

export type GroupId = typeof GROUPS[number]['id'];

export interface SectionProps {
  /** The person looks for this section, so nothing in it is folded away. */
  open: boolean;
  /** What the person searches for, for sections with a long list. */
  matches?: Matcher;
}

export interface SettingsSection {
  /** Its place in the address: `/settings?section=<id>`. */
  id: string;
  group: GroupId;
  title: TranslationKey;
  description?: TranslationKey;
  /** What else the search finds it by. */
  words: readonly TranslationKey[];
  /** The same in names that no language changes. */
  names?: readonly string[];
  Component: ComponentType<SectionProps>;
  /** What it changes belongs to the person alone, so everybody may. */
  isPersonal?: true;
  /** Without this right nothing in it can be read. */
  needs?: 'admin' | 'host' | 'installation';
}

export const SECTIONS: readonly SettingsSection[] = [
  {
    id: 'appearance',
    group: 'general',
    title: 'settings.section.theme',
    words: ['settings.theme.aria', 'settings.theme.dark', 'settings.theme.landscape', 'settings.shownWork', 'language.title', 'settings.words.appearance'],
    Component: AppearanceSettings,
    isPersonal: true,
  },
  {
    id: 'updates',
    group: 'general',
    title: 'settings.section.updates',
    words: ['settings.version.say', 'settings.version.before', 'newVersion.renew', 'settings.words.updates'],
    Component: UpdateSettings,
    needs: 'installation',
  },
  {
    id: 'chatNotes',
    group: 'notifications',
    title: 'settings.section.notifications',
    words: ['settings.notifications.chats', 'settings.notifications.sound', 'phone.tell', 'phone.list', 'settings.words.chatNotes'],
    Component: NotificationSettings,
    isPersonal: true,
  },
  {
    id: 'speech',
    group: 'notifications',
    title: 'settings.section.speech',
    words: ['settings.speech.enable', 'settings.speech.transcriptionModel', 'settings.speech.language', 'settings.words.speech'],
    Component: SpeechRecognitionSettings,
  },
  {
    id: 'approvals',
    group: 'access',
    title: 'settings.section.approvals',
    description: 'settings.section.approvalsDescription',
    words: ['chat.box.level.ask', 'chat.box.level.matters', 'chat.box.level.never', 'chat.card.alwaysAllow', 'settings.words.approvals'],
    Component: ApprovalSettings,
  },
  {
    id: 'folderAccess',
    group: 'access',
    title: 'settings.section.folderAccess',
    words: ['settings.folderAccess.label', 'settings.appViews.ask', 'settings.modelAccess.quickLabel', 'settings.modelAccess.directLabel', 'settings.words.folderAccess'],
    Component: AccessSettings,
  },
  {
    id: 'network',
    group: 'access',
    title: 'settings.section.network',
    words: ['settings.network.aria', 'settings.network.localNetwork', 'settings.network.public', 'settings.network.appViewAddress', 'settings.words.network'],
    Component: NetworkExposureSettings,
    needs: 'installation',
  },
  {
    id: 'encryption',
    group: 'access',
    title: 'settings.section.encryption',
    words: ['settings.encryption.changeTitle', 'settings.systemKey.recoveryTitle', 'settings.migration.title', 'settings.words.encryption'],
    Component: EncryptionSettings,
  },
  {
    id: 'privacy',
    group: 'access',
    title: 'settings.section.privacy',
    words: ['settings.privacy.shareLabel', 'settings.privacy.shareDescription', 'settings.words.privacy'],
    Component: UsageSignalSettings,
    needs: 'installation',
  },
  {
    id: 'dataFolder',
    group: 'storage',
    title: 'dataFolder.title',
    description: 'dataFolder.help',
    words: ['dataFolder.move', 'dataFolder.goBack', 'settings.words.dataFolder'],
    names: ['FLUJO_DATA_DIR'],
    Component: DataFolderSettings,
    needs: 'installation',
  },
  {
    id: 'storageUsage',
    group: 'storage',
    title: 'settings.storageUsage.title',
    description: 'settings.storageUsage.help',
    words: ['settings.storageUsage.tidy', 'settings.storageUsage.free', 'settings.words.storageUsage'],
    Component: StorageUsageSettings,
  },
  {
    id: 'fileStates',
    group: 'storage',
    title: 'settings.fileStates.title',
    description: 'settings.fileStates.help',
    words: ['settings.fileStates.delete', 'settings.words.fileStates'],
    Component: FileStatesSettings,
  },
  {
    id: 'backup',
    group: 'storage',
    title: 'settings.backup.create',
    words: ['settings.backup.title', 'settings.words.backup'],
    Component: CreateBackupSettings,
    needs: 'admin',
  },
  {
    id: 'restore',
    group: 'storage',
    title: 'settings.backup.restore',
    words: ['settings.backup.title', 'settings.backup.selectFile', 'settings.words.restore'],
    Component: RestoreBackupSettings,
    needs: 'admin',
  },
  {
    id: 'bringIn',
    group: 'storage',
    title: 'bringIn.title',
    description: 'bringIn.settings.description',
    words: ['settings.words.bringIn'],
    names: ['Claude Code', 'Codex', 'ChatGPT', 'OpenAI', 'Anthropic'],
    Component: BringInSettings,
  },
  {
    id: 'transfer',
    group: 'storage',
    title: 'settings.section.transfer',
    description: 'settings.section.transferHelp',
    words: ['settings.credentialTransfer.title', 'settings.personaRecovery.title', 'settings.words.transfer'],
    Component: TransferSettings,
    needs: 'admin',
  },
  {
    id: 'users',
    group: 'people',
    title: 'settings.section.users',
    words: ['settings.users.people.title', 'settings.users.teams.title', 'settings.users.tokens.title', 'settings.users.password', 'settings.words.users'],
    Component: UserAccountsSettings,
    isPersonal: true,
  },
  {
    id: 'afterRestart',
    group: 'running',
    title: 'settings.section.afterRestart',
    words: ['settings.afterRestart.goOn', 'settings.words.afterRestart'],
    Component: AfterRestartSettings,
  },
  {
    id: 'keepAwake',
    group: 'running',
    title: 'settings.section.keepAwake',
    words: ['settings.keepAwake.label', 'settings.words.keepAwake'],
    Component: KeepAwakeSettings,
    needs: 'installation',
  },
  {
    id: 'agentCapacity',
    group: 'running',
    title: 'settings.section.agentCapacity',
    description: 'settings.section.agentCapacityDescription',
    words: ['settings.agentCapacity.workflowSize', 'settings.agentCapacity.maxRuns', 'settings.agentCapacity.maxHelpers', 'settings.words.agentCapacity'],
    Component: AgentCapacitySettings,
    needs: 'installation',
  },
  {
    id: 'mcpStartup',
    group: 'running',
    title: 'settings.appsKeptReady.title',
    description: 'settings.appsKeptReady.help',
    words: ['settings.words.mcpStartup'],
    Component: AppsKeptReadySettings,
  },
  {
    id: 'limits',
    group: 'running',
    title: 'settings.section.limits',
    words: ['settings.limits.toolResultLimit', 'settings.words.limits'],
    Component: LimitSettings,
  },
  {
    id: 'monthAmount',
    group: 'running',
    title: 'settings.section.month',
    words: ['settings.month.amount', 'settings.month.pauses', 'settings.words.month'],
    Component: MonthAmountSettings,
    needs: 'admin',
  },
  {
    id: 'ultrateam',
    group: 'running',
    title: 'settings.section.ultrateam',
    words: ['ultrateam.settings.allow', 'ultrateam.fleet.connection', 'settings.words.ultrateam'],
    Component: UltrateamSettings,
    needs: 'host',
  },
  {
    id: 'globalEnv',
    group: 'running',
    title: 'settings.section.globalEnv',
    description: 'settings.globalEnv.description',
    words: ['settings.words.globalEnv'],
    Component: GlobalEnvSettings,
  },
  {
    id: 'address',
    group: 'running',
    title: 'settings.section.address',
    words: ['settings.address.port', 'settings.words.address'],
    names: ['FLUJO_PORT'],
    Component: AddressSettings,
    needs: 'installation',
  },
  {
    id: 'runtimeEnv',
    group: 'running',
    title: 'settings.section.runtimeEnv',
    words: ['settings.runtimeEnv.open', 'settings.words.runtimeEnv', ...SERVER_VALUES.map(({ name }) => `settings.start.${name}` as const)],
    names: SERVER_VALUES.map(({ name }) => name),
    Component: RuntimeEnvironmentSettings,
    needs: 'installation',
  },
];

/** What people look for here although it stands somewhere else. */
export const ELSEWHERE = [
  { id: 'tour', title: 'settings.elsewhere.tour', words: 'settings.words.elsewhere.tour', href: '/docs#tour' },
  { id: 'problem', title: 'help.problem', words: 'settings.words.elsewhere.problem', href: '/docs#problem' },
  { id: 'models', title: 'settings.elsewhere.models', words: 'settings.words.elsewhere.models', href: '/models' },
  { id: 'apps', title: 'settings.elsewhere.apps', words: 'settings.words.elsewhere.apps', href: '/mcp' },
  { id: 'phone', title: 'phone.title', words: 'phone.words', href: '/phone' },
  { id: 'usage', title: 'settings.elsewhere.usage', words: 'settings.words.elsewhere.usage', href: '/statistics' },
] as const satisfies readonly { id: string; title: TranslationKey; words: TranslationKey; href: string }[];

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

/** What an address opens. Without a section, or with one nobody knows, it opens the first group. */
export function placeOf(address: string | null): Place {
  const id = address === null ? undefined : EARLIER[address] ?? address;
  const section = SECTIONS.find((candidate) => candidate.id === id);
  if (section) return { group: section.group, section: section.id };
  return { group: GROUPS.find((group) => group.id === id)?.id ?? 'general' };
}
