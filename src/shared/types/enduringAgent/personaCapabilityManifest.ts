/**
 * Product-facing Persona capabilities.
 *
 * This is deliberately written in ordinary language. Runtime primitives may
 * implement a capability, but a capability is only considered shipped when it
 * has a discoverable UI location and a recovery/undo story here.
 */
export const PERSONA_NATIVE_ABILITY_IDS = [
  'remember',
  'recall',
  'resolve_conflict',
  'correct',
  'forget',
  'pin',
  'unpin',
  'work_item_list',
  'work_item_create',
  'work_item_goal_create',
  'work_item_runtime_read',
  'work_item_update',
  'work_item_complete',
  'work_item_promote_todo',
  'report_activity_outcome',
  'suggest_improvement',
] as const;

export type PersonaNativeAbilityId = (typeof PERSONA_NATIVE_ABILITY_IDS)[number];

/** Safe defaults for newly materialized Persona Core Flows. */
export const DEFAULT_PERSONA_NATIVE_ABILITY_IDS = PERSONA_NATIVE_ABILITY_IDS.filter(
  (ability): ability is Exclude<PersonaNativeAbilityId, 'forget' | 'resolve_conflict' | 'work_item_goal_create' | 'work_item_runtime_read'> => (
    ability !== 'forget' && ability !== 'resolve_conflict' && ability !== 'work_item_goal_create' && ability !== 'work_item_runtime_read'
  ),
);

export const PERSONA_CAPABILITY_AREAS = [
  'overview',
  'setup',
  'memory',
  'tasks',
  'automations',
] as const;

export type PersonaCapabilityArea = (typeof PERSONA_CAPABILITY_AREAS)[number];

export interface PersonaCapabilityDefinition {
  id: string;
  name: string;
  description: string;
  backendOperations: readonly string[];
  /** Public product endpoints exercised by this capability. */
  backendEndpoints: readonly string[];
  ui: {
    area: PersonaCapabilityArea;
    label: string;
    /** Concrete, discoverable UI owners. Kept here so parity is testable. */
    entryPoints: readonly string[];
  };
  availability: 'always' | 'configurable' | 'when-needed';
  recovery: string;
}

/**
 * One source of truth for user-operable Persona backend behavior. New shipped
 * operations belong in an existing entry or require a new UI-backed entry.
 */
export const PERSONA_CAPABILITY_MANIFEST = [
  {
    id: 'persona-lifecycle',
    name: 'Create and manage a Persona',
    description: 'Start from a Role, resume unfinished setup, change the Persona, or remove it.',
    backendOperations: [
      'personas.list',
      'personas.read',
      'personas.create',
      'personas.duplicate',
      'personas.creation-readiness',
      'personas.update',
      'personas.read-history',
      'personas.read-versions',
      'personas.restore-version',
      'personas.summarize',
      'personas.look-at-all',
      'personas.setup-options',
      'drafts.list',
      'drafts.read',
      'drafts.create',
      'drafts.update',
      'drafts.delete',
    ],
    backendEndpoints: [
      'GET /v1/personas',
      'POST /v1/personas',
      'POST /v1/personas/readiness',
      'GET /v1/personas/summary',
      'GET /v1/personas/overview',
      'GET /v1/personas/settings-options',
      'GET /v1/personas/[personaId]',
      'PATCH /v1/personas/[personaId]',
      'POST /v1/personas/[personaId]/duplicate',
      'GET /v1/personas/[personaId]/page',
      'GET /v1/personas/[personaId]/history',
      'GET /v1/personas/[personaId]/history/[key]',
      'GET /v1/personas/[personaId]/versions',
      'POST /v1/personas/[personaId]/versions',
      'GET /v1/persona-drafts',
      'POST /v1/persona-drafts',
      'GET /v1/persona-drafts/[draftId]',
      'PATCH /v1/persona-drafts/[draftId]',
      'DELETE /v1/persona-drafts/[draftId]',
    ],
    ui: {
      area: 'setup',
      label: 'Create or manage a Persona',
      entryPoints: [
        'src/frontend/components/Agents/list/ListPage.tsx',
        'src/frontend/components/Agents/create/MakeMemoryAgent.tsx',
        'src/frontend/components/AgentWithMemory/useAgentActions.tsx',
        'src/frontend/components/AgentWithMemory/setup/About.tsx',
        'src/frontend/components/AgentWithMemory/setup/OnItsOwn.tsx',
        'src/frontend/components/AgentWithMemory/EarlierVersions.tsx',
      ],
    },
    availability: 'always',
    recovery: 'Go on with an unfinished Persona from the list of agents or delete it.',
  },
  {
    id: 'goals-and-work',
    name: 'Take responsibility for goals',
    description: 'Accept a goal, keep it queued across restarts, and show when it is working, blocked, or done.',
    backendOperations: [
      'work-items.create',
      'work-items.assign',
      'work-items.update',
      'work-items.delete',
      'work-items.promote-todo',
      'work-items.pause',
      'work-items.stop',
      'work-items.retry',
      'work-items.move-earlier',
      'work-items.move-later',
      'activities.dispatch',
    ],
    backendEndpoints: [
      'GET /v1/personas/[personaId]/work-items',
      'POST /v1/personas/[personaId]/work-items',
      'GET /v1/personas/[personaId]/work-items/[workItemId]',
      'GET /v1/personas/[personaId]/work-items/[workItemId]/runtime',
      'GET /v1/personas/[personaId]/work-items/[workItemId]/source',
      'PATCH /v1/personas/[personaId]/work-items/[workItemId]',
      'DELETE /v1/personas/[personaId]/work-items/[workItemId]',
      'POST /v1/personas/[personaId]/work-items/[workItemId]/assign',
      'POST /v1/personas/[personaId]/work-items/[workItemId]/control',
      'POST /v1/personas/[personaId]/work-items/promote-todo',
      'GET /v1/personas/[personaId]/goal-admissions/[admissionKey]',
      'PUT /v1/personas/[personaId]/goal-admissions/[admissionKey]',
    ],
    ui: {
      area: 'overview',
      label: 'Give it a goal',
      entryPoints: ['src/frontend/components/AgentWithMemory/Overview.tsx', 'src/frontend/components/AgentWithMemory/tasks/Tasks.tsx'],
    },
    availability: 'always',
    recovery: 'Change, stop, go on with, or delete the goal under Tasks; a deleted one can be brought back.',
  },
  {
    id: 'memory',
    name: 'Remember useful context',
    description: 'Remember, find, correct, review, prioritize, and forget information with a visible source.',
    backendOperations: [
      'memory.remember',
      'memory.recall',
      'memory.resolve-conflict',
      'memory.correct',
      'memory.forget',
      'memory.pin',
      'memory.unpin',
      'memory.review',
      'memory.restore',
      'memory.confirm-by-itself',
    ],
    backendEndpoints: [
      'GET /v1/personas/[personaId]/memories',
      'GET /v1/personas/[personaId]/notes',
      'POST /v1/personas/[personaId]/memories',
      'GET /v1/personas/[personaId]/memories/copies',
      'GET /v1/personas/[personaId]/memories/[memoryId]',
      'DELETE /v1/personas/[personaId]/memories/[memoryId]',
      'POST /v1/personas/[personaId]/memories/[memoryId]/resolve-conflict',
      'DELETE /v1/personas/[personaId]/memories/[memoryId]/resolve-conflict',
      'POST /v1/personas/[personaId]/memories/[memoryId]/activate',
      'POST /v1/personas/[personaId]/memories/[memoryId]/correct',
      'POST /v1/personas/[personaId]/memories/[memoryId]/pin',
      'DELETE /v1/personas/[personaId]/memories/[memoryId]/pin',
      'POST /v1/personas/[personaId]/memories/[memoryId]/restore',
      'GET /v1/personas/memory-settings',
      'PATCH /v1/personas/memory-settings',
    ],
    ui: {
      area: 'memory',
      label: 'Memory',
      entryPoints: ['src/frontend/components/AgentWithMemory/memory/Memory.tsx'],
    },
    availability: 'configurable',
    recovery: 'Correct a note or forget it; a forgotten note and an earlier text can be brought back.',
  },
  {
    id: 'effective-abilities',
    name: 'Understand and choose abilities',
    description: 'Show the Apps, specialist Behaviors, memory, and Task actions the Persona can really use.',
    backendOperations: [
      'abilities.preview',
      'abilities.configure',
    ],
    backendEndpoints: ['GET /v1/personas/[personaId]/execution-preview'],
    ui: {
      area: 'overview',
      label: 'What it can do',
      entryPoints: [
        'src/frontend/components/AgentWithMemory/CanDo.tsx',
        'src/frontend/components/Agents/steps/forms/AbilityOptions.tsx',
      ],
    },
    availability: 'configurable',
    recovery: 'Turn individual abilities off in the options of its AI step.',
  },
  {
    id: 'behaviors',
    name: 'Use specialist Behaviors',
    description: 'Call the Persona\'s selected Behavior Flows while keeping their setup editable on their own pages.',
    backendOperations: [
      'behaviors.add',
      'behaviors.replace',
      'behaviors.activate',
      'behaviors.remove',
      'behaviors.reconcile-core',
    ],
    backendEndpoints: [
      'GET /v1/personas/[personaId]/composition',
      'PATCH /v1/personas/[personaId]/composition',
      'POST /v1/personas/[personaId]/composition/copy',
      'POST /v1/personas/[personaId]/composition/behaviors',
      'POST /v1/personas/[personaId]/behaviors/[behaviorId]/activate',
      'POST /v1/personas/[personaId]/core/reconcile',
    ],
    ui: {
      area: 'setup',
      label: 'Abilities',
      entryPoints: ['src/frontend/components/AgentWithMemory/setup/HowItWorks.tsx'],
    },
    availability: 'configurable',
    recovery: 'Switch back to the shared Flow or choose the earlier Behavior Flow.',
  },
  {
    id: 'apps',
    name: 'Use selected Apps',
    description: 'Use only the App accounts selected for the Persona\'s main Flow.',
    backendOperations: [
      'apps.add',
      'apps.replace',
      'apps.remove',
      'apps.open',
    ],
    backendEndpoints: [
      'GET /v1/personas/[personaId]/app-grants',
      'POST /v1/personas/[personaId]/app-grants',
      'PATCH /v1/personas/[personaId]/app-grants/[grantId]',
      'DELETE /v1/personas/[personaId]/app-grants/[grantId]',
      'POST /v1/personas/[personaId]/app-grants/[grantId]/launch',
    ],
    ui: {
      area: 'setup',
      label: 'Apps',
      entryPoints: ['src/frontend/components/AgentWithMemory/setup/Apps.tsx'],
    },
    availability: 'configurable',
    recovery: 'Remove or switch an App account from Setup.',
  },
  {
    id: 'improvements',
    name: 'Improve with review and undo',
    description: 'Show evaluated Behavior suggestions, let the user apply them, and make every applied change reversible.',
    backendOperations: [
      'improvements.list',
      'improvements.propose',
      'improvements.approve',
      'improvements.activate',
      'improvements.reject',
      'improvements.rollback',
      'improvements.promote-to-role',
    ],
    backendEndpoints: [
      'GET /v1/personas/[personaId]/improvements',
      'POST /v1/personas/[personaId]/improvements/[proposalId]/apply',
      'POST /v1/personas/[personaId]/improvements/[proposalId]/reject',
      'DELETE /v1/personas/[personaId]/improvements/[proposalId]/reject',
      'POST /v1/personas/[personaId]/improvements/[proposalId]/undo',
      'POST /v1/personas/[personaId]/improvements/[proposalId]/promote',
    ],
    ui: {
      area: 'setup',
      label: 'Suggestions',
      entryPoints: ['src/frontend/components/AgentWithMemory/setup/Suggestions.tsx'],
    },
    availability: 'when-needed',
    recovery: 'Go back to before under Suggestions in the setup.',
  },
  {
    id: 'conversations',
    name: 'Talk naturally',
    description: 'Chat with the Persona\'s main role or one specialist Behavior and keep the conversation as its shared record.',
    backendOperations: [
      'conversations.start',
      'conversations.send',
      'conversations.choose-behavior',
    ],
    backendEndpoints: [
      'POST /v1/chat/conversations',
      'POST /v1/chat/completions',
    ],
    ui: {
      area: 'overview',
      label: 'Chat',
      entryPoints: [
        'src/frontend/components/AgentWithMemory/AgentHead.tsx',
        'src/frontend/chat/setup/AnswererChooser.tsx',
      ],
    },
    availability: 'always',
    recovery: 'Open the saved conversation again or start a new one from the Persona.',
  },
  {
    id: 'meetings',
    name: 'Join a meeting',
    description: 'Add a Persona with its main role or one specialist Behavior and keep that choice visible.',
    backendOperations: ['meetings.add-persona'],
    backendEndpoints: ['POST /v1/meetings'],
    ui: {
      area: 'overview',
      label: 'Meet',
      entryPoints: [
        'src/frontend/components/AgentWithMemory/AgentHead.tsx',
        'src/frontend/chat/setup/meeting/MeetingPages.tsx',
      ],
    },
    availability: 'always',
    recovery: 'Remove the Persona before starting, or end the meeting from its controls.',
  },
  {
    id: 'automations',
    name: 'Work on a schedule or event',
    description: 'Run the Persona, or one selected Behavior, when a schedule or chosen event happens.',
    backendOperations: [
      'automations.create-persona-target',
      'automations.update-persona-target',
      'automations.clear-persona-target',
    ],
    backendEndpoints: [
      'POST /api/planned-executions',
      'PATCH /api/planned-executions/[id]',
    ],
    ui: {
      area: 'automations',
      label: 'Automations',
      entryPoints: ['src/frontend/components/automations/AutomationsPage.tsx'],
    },
    availability: 'configurable',
    recovery: 'Pause, edit, or delete the automation.',
  },
  {
    id: 'runtime-recovery',
    name: 'Recover interrupted work',
    description: 'Keep durable work safe and offer a friendly repair action if it cannot resume automatically.',
    backendOperations: ['runtime.inspect', 'runtime.recover'],
    backendEndpoints: [
      'POST /v1/personas/[personaId]/runtime-recovery',
      'GET /v1/personas/[personaId]/storage-stats',
    ],
    ui: {
      area: 'overview',
      label: 'Get it going again',
      entryPoints: ['src/frontend/components/AgentWithMemory/StuckNote.tsx'],
    },
    availability: 'when-needed',
    recovery: 'Choose Get it going again on the overview of the agent.',
  },
  {
    id: 'privacy-and-portability',
    name: 'Control Persona data',
    description: 'See what a saved file contains, and delete the agent with a way back.',
    backendOperations: [
      'settings.update',
      'export.preview',
      'export.download',
      'deletion.preview',
      'deletion.confirm',
    ],
    backendEndpoints: [
      'POST /v1/personas/[personaId]/export-preview',
      'POST /v1/personas/[personaId]/export',
      'GET /v1/personas/[personaId]/deletion-preview',
      'DELETE /v1/personas/[personaId]',
    ],
    ui: {
      area: 'overview',
      label: 'Save its setup as a file',
      entryPoints: ['src/frontend/components/AgentWithMemory/SaveCopySheet.tsx', 'src/frontend/components/AgentWithMemory/AgentGone.tsx'],
    },
    availability: 'always',
    recovery: 'A deleted agent can be brought back from its page or from the list of agents.',
  },
] as const satisfies readonly PersonaCapabilityDefinition[];

export const PERSONA_UI_MAPPED_BACKEND_OPERATIONS = Object.freeze(
  PERSONA_CAPABILITY_MANIFEST.flatMap((capability) => capability.backendOperations),
);

export const PERSONA_UI_MAPPED_BACKEND_ENDPOINTS = Object.freeze(
  PERSONA_CAPABILITY_MANIFEST.flatMap((capability) => capability.backendEndpoints),
);
