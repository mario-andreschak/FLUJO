import type { ComponentType } from 'react';
import type { TranslationKey } from '@/frontend/i18n';
import AccessSettings from './AccessSettings';
import AgentCapacitySettings from './AgentCapacitySettings';
import AppearanceSettings from './AppearanceSettings';
import AppsKeptReadySettings from './AppsKeptReadySettings';
import CreateBackupSettings from './CreateBackupSettings';
import EncryptionSettings from './EncryptionSettings';
import FileStatesSettings from './FileStatesSettings';
import GlobalEnvSettings from './GlobalEnvSettings';
import LimitSettings from './LimitSettings';
import NetworkExposureSettings from './NetworkExposureSettings';
import NotificationSettings from './NotificationSettings';
import RestoreBackupSettings from './RestoreBackupSettings';
import RuntimeEnvironmentSettings from './RuntimeEnvironmentSettings';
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

export interface SettingsSection {
  /** Its place in the address: `/settings?section=<id>`. */
  id: string;
  group: GroupId;
  title: TranslationKey;
  description?: TranslationKey;
  /** What else the search finds it by. */
  words: readonly TranslationKey[];
  /** `open`: the person looks for this section, so nothing in it is folded away. */
  Component: ComponentType<{ open: boolean }>;
}

export const SECTIONS: readonly SettingsSection[] = [
  {
    id: 'appearance',
    group: 'general',
    title: 'settings.section.theme',
    words: ['settings.theme.aria', 'settings.theme.dark', 'settings.theme.landscape', 'language.title'],
    Component: AppearanceSettings,
  },
  {
    id: 'updates',
    group: 'general',
    title: 'settings.section.updates',
    words: ['settings.update.checkStartup', 'settings.update.version'],
    Component: UpdateSettings,
  },
  {
    id: 'chatNotes',
    group: 'notifications',
    title: 'settings.section.notifications',
    words: ['settings.notifications.chats', 'settings.notifications.sound'],
    Component: NotificationSettings,
  },
  {
    id: 'speech',
    group: 'notifications',
    title: 'settings.section.speech',
    words: ['settings.speech.enable', 'settings.speech.transcriptionModel', 'settings.speech.language'],
    Component: SpeechRecognitionSettings,
  },
  {
    id: 'folderAccess',
    group: 'access',
    title: 'settings.section.folderAccess',
    words: ['settings.folderAccess.label', 'settings.appViews.ask', 'settings.modelAccess.quickLabel', 'settings.modelAccess.directLabel'],
    Component: AccessSettings,
  },
  {
    id: 'network',
    group: 'access',
    title: 'settings.section.network',
    words: ['settings.network.aria', 'settings.network.localNetwork', 'settings.network.public', 'settings.network.appViewAddress'],
    Component: NetworkExposureSettings,
  },
  {
    id: 'encryption',
    group: 'access',
    title: 'settings.section.encryption',
    words: ['settings.encryption.changeTitle', 'settings.systemKey.recoveryTitle', 'settings.migration.title'],
    Component: EncryptionSettings,
  },
  {
    id: 'privacy',
    group: 'access',
    title: 'settings.section.privacy',
    words: ['settings.privacy.shareLabel', 'settings.privacy.shareDescription'],
    Component: UsageSignalSettings,
  },
  {
    id: 'storageUsage',
    group: 'storage',
    title: 'settings.storageUsage.title',
    description: 'settings.storageUsage.help',
    words: ['settings.storageUsage.tidy', 'settings.storageUsage.free'],
    Component: StorageUsageSettings,
  },
  {
    id: 'fileStates',
    group: 'storage',
    title: 'settings.fileStates.title',
    description: 'settings.fileStates.help',
    words: ['settings.fileStates.delete'],
    Component: FileStatesSettings,
  },
  {
    id: 'backup',
    group: 'storage',
    title: 'settings.backup.create',
    words: ['settings.backup.title'],
    Component: CreateBackupSettings,
  },
  {
    id: 'restore',
    group: 'storage',
    title: 'settings.backup.restore',
    words: ['settings.backup.title', 'settings.backup.selectFile'],
    Component: RestoreBackupSettings,
  },
  {
    id: 'transfer',
    group: 'storage',
    title: 'settings.section.transfer',
    description: 'settings.section.transferHelp',
    words: ['settings.credentialTransfer.title', 'settings.personaRecovery.title'],
    Component: TransferSettings,
  },
  {
    id: 'users',
    group: 'people',
    title: 'settings.section.users',
    words: ['settings.users.people.title', 'settings.users.teams.title', 'settings.users.tokens.title', 'settings.users.password'],
    Component: UserAccountsSettings,
  },
  {
    id: 'agentCapacity',
    group: 'running',
    title: 'settings.section.agentCapacity',
    description: 'settings.section.agentCapacityDescription',
    words: ['settings.agentCapacity.workflowSize', 'settings.agentCapacity.maxRuns', 'settings.agentCapacity.maxHelpers'],
    Component: AgentCapacitySettings,
  },
  {
    id: 'mcpStartup',
    group: 'running',
    title: 'settings.appsKeptReady.title',
    description: 'settings.appsKeptReady.help',
    words: [],
    Component: AppsKeptReadySettings,
  },
  {
    id: 'limits',
    group: 'running',
    title: 'settings.section.limits',
    words: ['settings.limits.toolResultLimit'],
    Component: LimitSettings,
  },
  {
    id: 'ultrateam',
    group: 'running',
    title: 'settings.section.ultrateam',
    words: ['ultrateam.settings.allow', 'ultrateam.fleet.connection'],
    Component: UltrateamSettings,
  },
  {
    id: 'globalEnv',
    group: 'running',
    title: 'settings.section.globalEnv',
    description: 'settings.globalEnv.description',
    words: [],
    Component: GlobalEnvSettings,
  },
  {
    id: 'runtimeEnv',
    group: 'running',
    title: 'settings.section.runtimeEnv',
    words: ['settings.runtimeEnv.open'],
    Component: RuntimeEnvironmentSettings,
  },
];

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
