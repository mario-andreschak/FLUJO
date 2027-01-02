import type { PlacesOf } from '@/frontend/components/shared/setup/savedFields';
import type { Flow } from '@/shared/types/flow';

/** What is saved for the whole agent. Its steps and ways have windows of their own. */
export const AGENT_FIELDS: PlacesOf<Flow> = {
  name: 'own',
  description: 'own',
  allowedModels: 'own',
  nodes: 'own',
  edges: 'own',
  folder: { as: 'words', label: 'setup.folder' },
  favorite: { as: 'yesNo', label: 'setup.favorite' },
  behaviorRules: { as: 'data', label: 'setup.agent.rules', help: 'setup.agent.rules.help' },
  input: 'own',
  id: 'kept',
  apiName: 'kept',
  createdAt: 'kept',
  updatedAt: 'kept',
  personaOwnership: 'kept',
  executionDependencies: 'kept',
  inCopy: 'kept',
};
