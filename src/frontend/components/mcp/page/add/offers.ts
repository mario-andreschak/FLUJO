import type { MCPServerConfig } from '@/shared/types/mcp';
import type { McpAssistantCandidate } from '@/shared/types/mcp/assistant';
import {
  applySpotlightEnvDefaults, buildConfigFromOption, displayName, getInstallOptions, isVerifiedStatus, verificationStatusOf,
  type RegistryServer, type RegistryServerResult,
} from '@/utils/mcp/registry';

export type NewApp = Partial<MCPServerConfig>;

export interface OfferChoice {
  /** The package or address, as its maker names it. */
  label: string;
  /** Runs as a program on the computer of FLUJO. */
  isHere: boolean;
  config: NewApp;
}

/** An app somebody offers, with everything a person sees before adding it. */
export interface AppOffer {
  id: string;
  title: string;
  about?: string;
  /** Who offers it, as the market names it. */
  origin?: string;
  /** Missing where nobody says whether its maker was checked. */
  isUnverified?: boolean;
  /** In the last week. */
  downloads?: number;
  /** On GitHub. */
  stars?: number;
  repositoryUrl?: string;
  website?: string;
  notes: string[];
  choices: OfferChoice[];
  /** The app is here already and only has to be opened. */
  existingName?: string;
}

const githubPage = (server: RegistryServer) => {
  const url = server.repository?.url;
  return url && URL.canParse(url) && new URL(url).hostname === 'github.com' ? url : undefined;
};

export function offerFromMarket(result: RegistryServerResult, env?: Record<string, string>): AppOffer {
  const { server, quality } = result;
  return {
    id: server.name,
    title: displayName(server),
    about: server.description,
    origin: server.name,
    isUnverified: !isVerifiedStatus(verificationStatusOf(result)),
    downloads: quality?.weeklyDownloads,
    stars: quality?.stars,
    repositoryUrl: githubPage(server),
    website: server.websiteUrl,
    notes: [],
    choices: getInstallOptions(server).map(option => ({
      label: option.label,
      isHere: option.kind === 'package',
      config: applySpotlightEnvDefaults(buildConfigFromOption(server, option), env),
    })),
  };
}

export function offerFromAi(candidate: McpAssistantCandidate): AppOffer {
  return {
    id: candidate.id,
    title: candidate.title,
    about: candidate.description,
    origin: candidate.registryName,
    repositoryUrl: candidate.repositoryUrl,
    notes: [...candidate.reasons, candidate.freeNote, ...candidate.warnings, candidate.authHelp ?? ''].filter(Boolean),
    choices: [{
      label: candidate.registryName,
      isHere: candidate.plan.transport === 'stdio',
      config: { ...candidate.config, requiredValues: [...new Set([...candidate.config.requiredValues ?? [], ...candidate.requiredInputs])] },
    }],
    existingName: candidate.action === 'configure-existing' ? candidate.existingServerName : undefined,
  };
}

/** A pasted app that still asks for something. */
export const offerOf = (config: NewApp): AppOffer => ({
  id: config.name ?? '',
  title: config.name ?? '',
  notes: [],
  choices: [{ label: config.name ?? '', isHere: config.transport === 'stdio', config }],
});
