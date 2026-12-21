import type { FleetProvider } from '@/shared/types/fleet';
import type { TranslationKey } from '@/frontend/i18n/messages';

export interface ProviderField {
  name: string;
  label: TranslationKey;
  secret: boolean;
  optional?: boolean;
}

export interface ProviderInfo {
  /** Where the person makes the key (or installs Docker). */
  keyUrl: string;
  fields: ProviderField[];
  blurb: TranslationKey;
  where: TranslationKey;
  access: TranslationKey;
}

/** What each provider needs from the person, and where they get it. */
export const PROVIDER_INFO: Record<FleetProvider, ProviderInfo> = {
  docker: {
    keyUrl: 'https://docs.docker.com/get-started/get-docker/',
    fields: [],
    blurb: 'fleet.provider.docker.blurb',
    where: 'fleet.provider.docker.where',
    access: 'fleet.provider.docker.access',
  },
  modal: {
    keyUrl: 'https://modal.com/settings/tokens',
    fields: [
      { name: 'tokenId', label: 'fleet.account.tokenId', secret: false },
      { name: 'tokenSecret', label: 'fleet.account.tokenSecret', secret: true },
    ],
    blurb: 'fleet.provider.modal.blurb',
    where: 'fleet.provider.modal.where',
    access: 'fleet.provider.modal.access',
  },
  runpod: {
    keyUrl: 'https://www.console.runpod.io/user/settings',
    fields: [{ name: 'apiKey', label: 'fleet.account.apiKey', secret: true }],
    blurb: 'fleet.provider.runpod.blurb',
    where: 'fleet.provider.runpod.where',
    access: 'fleet.provider.runpod.access',
  },
  fly: {
    keyUrl: 'https://fly.io/user/personal_access_tokens',
    fields: [
      { name: 'token', label: 'fleet.account.token', secret: true },
      { name: 'org', label: 'fleet.account.org', secret: false, optional: true },
    ],
    blurb: 'fleet.provider.fly.blurb',
    where: 'fleet.provider.fly.where',
    access: 'fleet.provider.fly.access',
  },
};
