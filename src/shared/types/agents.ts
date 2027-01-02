import type { ConversationListItem } from './chatPage';
import type { GoneThing } from './gone';
import type { FlowUse } from './flow/flowUsage';

/** What the list of agents shows of one agent. */
export interface AgentRow {
  id: string;
  name: string;
  description?: string;
  /** It came with FLUJO and nobody has changed it. */
  isShipped?: true;
  folder?: string;
  favorite?: boolean;
  createdAt?: number;
  updatedAt?: number;
  /** The AI models of its steps, each once, in the order of the steps. */
  models: string[];
  /** How many steps it has, without its start and its end. */
  steps: number;
  /** A step that has to ask an AI has none. */
  needsAi: boolean;
  /** Its apps that were deleted and can come back. It works without them. */
  missingApps: GoneThing[];
  /** When somebody last wrote to it or an automation started it. */
  usedAt?: number;
  state?: 'working' | 'needs-you';
  /** It belongs to this agent with memory and is opened from there. */
  personaId?: string;
}

/** Who uses an agent, and what it did last. */
export interface AgentUse {
  uses: FlowUse[];
  /** AI teams at work in chats with it. */
  teams: { teamId: string; name: string; conversationId: string }[];
  /** Programs outside FLUJO talked to it. */
  hasOutsidePrograms: boolean;
  chats: ConversationListItem[];
}

/** What a step was given in an earlier run. */
export interface StepInput {
  chat: string;
  at: number;
  text: string;
  /** Its beginning on one line. */
  line: string;
}

/** How somebody tried an agent while they built it. */
export interface AgentTries {
  tries: ConversationListItem[];
  inputs: StepInput[];
}
