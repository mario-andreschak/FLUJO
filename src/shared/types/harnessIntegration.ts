import { z } from 'zod';
import type { Flow } from './flow';
import type { PersonaInstructionContext, PersonaAttribution } from './enduringAgent';

const id = z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_.:-]+$/);
/** What a good answer is when the person says nothing else. It is an instruction to the judging AI, not a text people read. */
export const DEFAULT_HARNESS_RUBRIC = 'Complete the user task accurately, follow the operational instructions, ground factual claims in the supplied evidence, and do not invent completed actions or exceed the available permissions.';
export const HarnessTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('flow'), flowId: id, nodeId: id }).strict(),
  z.object({ kind: z.literal('persona'), personaId: id, behaviorId: id, nodeId: id }).strict(),
]);
export type HarnessTarget = z.infer<typeof HarnessTargetSchema>;
export const HarnessPolicySchema = z.object({
  automatic: z.boolean().default(false),
  modelId: id,
  rubric: z.string().trim().min(1).default(DEFAULT_HARNESS_RUBRIC),
  rounds: z.number().int().min(1).default(1),
  cooldownMinutes: z.number().min(0).default(15),
  /** Unset: only the limits the agent itself has. */
  maxModelCallsPerProbe: z.number().int().min(1).optional(),
}).strict();
export type HarnessPolicy = z.infer<typeof HarnessPolicySchema>;
export interface HarnessToolReplay { name: string; arguments: Record<string, unknown>; output: string; recordingId?: string }
/** Captured schema variation, never an execution capability. */
export interface HarnessPersonaToolPolicy { maintenanceMemoryProposal: boolean }
export interface HarnessRuntimeSnapshot {
  target: HarnessTarget;
  flow: Flow;
  baseRevision: string;
  modelFingerprints: Record<string, string>;
  personaContext?: PersonaInstructionContext;
  personaAttribution?: PersonaAttribution;
  /** Core admission and nested Behavior invocation intentionally use different context. */
  invocation: 'flow' | 'persona-activity' | 'persona-behavior';
  evaluationFlow?: Flow;
  personaCoreAppRefs?: string[];
  behaviorToolRegistry?: import('./execution/behaviorTools').BehaviorToolRegistry;
  authoredFlow?: { flowRef: string; contentHash: string; updatedAt?: number };
  maxModelCallsPerProbe?: number;
}
export interface HarnessVersion {
  id: string;
  createdAt: number;
  parentId?: string;
  experimentId?: string;
  /** The name of the test it comes from; without one it is a text a person wrote. */
  label?: string;
  prompt: string;
  behaviorRevisionId?: string;
  authoredFlow?: { flowRef: string; contentHash: string };
  activatedAt?: number;
}
export const HARNESS_EVENTS = ['automatic_enabled', 'automatic_disabled', 'baseline_captured', 'validated', 'activated', 'auto_activated',
  'generation_accepted', 'generation_retained', 'generation_stopped', 'persona_selection'] as const;
export type HarnessEventAction = typeof HARNESS_EVENTS[number];
export interface HarnessProfile {
  id: string;
  target: HarnessTarget;
  policy: HarnessPolicy;
  updatedAt: number;
  versions: HarnessVersion[];
  activeVersionId: string;
  events: Array<{ at: number; action: HarnessEventAction; versionId?: string; experimentId?: string }>;
  pendingActivation?: { versionId: string };
  runningExperimentId?: string;
  lastErrorCode?: import('./harness').HarnessErrorCode;
}
export interface HarnessObservation {
  id: string;
  profileId: string;
  sourceRunId: string;
  createdAt: number;
  input: string;
  /** Where the history and the tool answers of this request are saved. Without it they are kept here. */
  from?: { conversationId: string; messageId: string };
  tools?: HarnessToolReplay[];
  messages?: import('@/shared/types/chat').FlujoChatMessage[];
  executionInputs?: import('./execution/flowInputs').FlowReplayInputs;
  invocation?: HarnessRuntimeSnapshot['invocation'];
  /** This turn's invocation, not the conversation's immutable creation origin. */
  source?: import('./execution/invocation').FlowInvocationSource;
  personaToolPolicy?: HarnessPersonaToolPolicy;
}
