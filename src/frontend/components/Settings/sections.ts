import type { ComponentType } from 'react';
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
import SpeechRecognitionSettings from './SpeechRecognitionSettings';
import StorageUsageSettings from './StorageUsageSettings';
import TransferSettings from './TransferSettings';
import UltrateamSettings from './UltrateamSettings';
import UpdateSettings from './UpdateSettings';
import UsageSignalSettings from './UsageSignalSettings';
import UserAccountsSettings from './UserAccountsSettings';
import WebsitesSettings from './WebsitesSettings';
import { PLACES, type PlaceId, type SettingsPlace } from './places';
import type { Matcher } from './searching';

export interface SectionProps {
  /** The person looks for this section, so nothing in it is folded away. */
  open: boolean;
  /** What the person searches for, for sections with a long list. */
  matches?: Matcher;
}

const COMPONENTS: Readonly<Record<PlaceId, ComponentType<SectionProps>>> = {
  appearance: AppearanceSettings,
  updates: UpdateSettings,
  chatNotes: NotificationSettings,
  speech: SpeechRecognitionSettings,
  approvals: ApprovalSettings,
  folderAccess: AccessSettings,
  network: NetworkExposureSettings,
  websites: WebsitesSettings,
  encryption: EncryptionSettings,
  privacy: UsageSignalSettings,
  dataFolder: DataFolderSettings,
  storageUsage: StorageUsageSettings,
  fileStates: FileStatesSettings,
  backup: CreateBackupSettings,
  restore: RestoreBackupSettings,
  bringIn: BringInSettings,
  transfer: TransferSettings,
  users: UserAccountsSettings,
  afterRestart: AfterRestartSettings,
  keepAwake: KeepAwakeSettings,
  agentCapacity: AgentCapacitySettings,
  mcpStartup: AppsKeptReadySettings,
  limits: LimitSettings,
  monthAmount: MonthAmountSettings,
  ultrateam: UltrateamSettings,
  globalEnv: GlobalEnvSettings,
  address: AddressSettings,
  runtimeEnv: RuntimeEnvironmentSettings,
};

interface SettingsSection extends SettingsPlace {
  id: PlaceId;
  Component: ComponentType<SectionProps>;
}

export const SECTIONS: readonly SettingsSection[] = PLACES.map(place => ({ ...place, Component: COMPONENTS[place.id] }));
