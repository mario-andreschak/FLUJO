import type { Flow } from './flow';
import type { NormalizedChatError } from '@/shared/types/execution/errors';
import type { FileWatchTriggerConfig, ScheduleTriggerConfig, UrlWatchTriggerConfig } from '@/shared/types/plannedExecution';
import type { HumanRoute } from '@/utils/shared/humanStep';
import type { StepKind } from './stepKinds';
import type {
  StepAgentSuggestion,
  StepToolSuggestion,
} from './assistance';

/** How deep helpers may use helpers of their own unless the person says otherwise. */
export const DEFAULT_VISUAL_GENERATION_DEPTH = 8;

export interface VisualGenerationStep {
  id: string;
  kind: StepKind;
  label: string;
  task: string;
  tools: string[];
  connectedAgentIds: string[];
}

export interface VisualGenerationAgent {
  id: string;
  name: string;
  goal: string;
  depth: number;
  parentAgentId?: string;
  parentStepId?: string;
  steps: VisualGenerationStep[];
  status: 'building' | 'checking' | 'ready' | 'needs-attention';
}

export interface VisualGenerationDecision {
  id: string;
  agentId: string;
  stepId: string;
  kind: 'tool' | 'existing-agent' | 'new-agent';
  label: string;
  decision: 'accepted' | 'rejected';
  reason: string;
}

/** What starts the built agent by itself, on the clock of the person. */
export type StartOfBuiltAgent = (
  | Pick<ScheduleTriggerConfig, 'type' | 'cron'>
  | Pick<UrlWatchTriggerConfig, 'type' | 'cron' | 'url'>
  | Pick<FileWatchTriggerConfig, 'type' | 'path'>
) & { message: string };

/** Where a person does by hand what the building AI could not do. */
export const PLACES_TO_FINISH = ['apps', 'ais', 'automations', 'steps'] as const;
export type PlaceToFinish = typeof PLACES_TO_FINISH[number];

export interface LeftToDo {
  /** One line in the language of the person. */
  text: string;
  place: PlaceToFinish;
}

export interface VisualGenerationResult {
  flow: Flow;
  flows: Flow[];
  rootFlowId: string;
  validation: {
    issues: Array<{ severity: string; code: string; message: string }>;
    errorCount: number;
    warningCount: number;
    isRunnable: boolean;
  };
  attempts: number;
  start?: StartOfBuiltAgent;
  leftToDo: LeftToDo[];
  installedServers: Array<{
    name: string;
    tools: string[];
    alreadyExisted?: boolean;
    command?: string;
    args?: string[];
    verificationStatus?: string;
  }>;
}

export type VisualGenerationEvent =
  | {
      type: 'session-started';
      sessionId: string;
      maxDepth: number;
      message: string;
    }
  | {
      type: 'activity';
      message: string;
      agentId?: string;
      stepId?: string;
    }
  | {
      type: 'agent-created';
      agent: VisualGenerationAgent;
    }
  | {
      type: 'agent-focused';
      agentId: string;
    }
  | {
      type: 'step-added' | 'step-updated';
      agentId: string;
      step: VisualGenerationStep;
    }
  | {
      type: 'routes-updated';
      agentId: string;
      routes: Array<{
        from: string;
        to: string;
        when?: {
          kind: 'contains' | 'equals' | 'regex' | 'always';
          value?: string;
          ignoreCase?: boolean;
          negate?: boolean;
        };
        humanOutcome?: HumanRoute;
      }>;
    }
  | {
      /** Exact read-only expert-canvas representation of the current agent draft. */
      type: 'flow-preview';
      agentId: string;
      flow: Flow;
      revision: number;
    }
  | {
      type: 'suggestions';
      agentId: string;
      stepId: string;
      tools: StepToolSuggestion[];
      agents: StepAgentSuggestion[];
    }
  | {
      type: 'suggestion-decision';
      decision: VisualGenerationDecision;
    }
  | {
      type: 'agent-status';
      agentId: string;
      status: VisualGenerationAgent['status'];
      errorCount?: number;
      warningCount?: number;
    }
  | {
      type: 'marketplace-results';
      query: string;
      count: number;
    }
  | {
      type: 'connector-installed';
      name: string;
      tools: string[];
      alreadyExisted?: boolean;
    }
  | {
      type: 'complete';
      result: VisualGenerationResult;
    }
  | {
      type: 'error';
      error: string;
      /** What the AI answered instead of building. */
      lastError?: NormalizedChatError;
    };

export interface StartVisualGenerationInput {
  description: string;
  modelId: string;
  maxDepth: number;
  allowInstall?: boolean;
}
