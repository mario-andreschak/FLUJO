import type OpenAI from 'openai';
import type { AskedFlujoTool } from '@/shared/flujoTools';
import type { TriggerConfig } from './plannedExecution';

/** When a chat asks before a tool runs, from the strictest to the freest. `looks`: whoever is asked for an opinion only looks around unasked. */
export const APPROVAL_LEVELS = ['ask', 'looks', 'matters', 'never'] as const;
export type ApprovalLevel = typeof APPROVAL_LEVELS[number];
/** The stricter of two levels. */
export const stricterLevel = (a: ApprovalLevel, b: ApprovalLevel): ApprovalLevel =>
  APPROVAL_LEVELS[Math.min(APPROVAL_LEVELS.indexOf(a), APPROVAL_LEVELS.indexOf(b))];
/** The ones a person chooses between. */
export const LEVELS_TO_CHOOSE = ['ask', 'matters', 'never'] as const satisfies readonly ApprovalLevel[];
export type ChosenLevel = typeof LEVELS_TO_CHOOSE[number];
/** What this computer can demand of every chat. */
export type DemandedLevel = Exclude<ChosenLevel, 'never'>;
/** A level, or what outside programs say with `requireApproval`: yes is "asks before everything", no is "never asks". */
export type RequestedApproval = boolean | ApprovalLevel;

export const isRequestedApproval = (value: unknown): value is RequestedApproval =>
  typeof value === 'boolean' || APPROVAL_LEVELS.some((level) => level === value);

/** What matters to a person, in the order the settings show it. */
export const WHAT_MATTERS = [
  'deleteForGood', 'delete', 'change', 'system', 'publish', 'send', 'download', 'secret', 'signIn', 'unclear', 'typing', 'page',
  'appDelete', 'appSend', 'appPay', 'appInvite', 'appChange', 'appUnknown', 'agent', 'flujo',
] as const;
/** What a call does that asks: something that matters, more than a look by whoever is asked for an opinion, or any call where a chat asks before everything. */
export type AskedKind = typeof WHAT_MATTERS[number] | 'looks' | 'every';
/** Why a call needs a person. Each one has a sentence in the catalog `approvals.ts`. */
export type AskReason = AskedKind | 'step' | 'changed' | 'computer' | 'machine' | 'test';

/** What a person allows for good: one kind of action of one tool, in one folder or chat. */
export interface PermissionScope {
  /** The app's id. Several apps can have the same shown name. FLUJO's own tools have none. */
  app?: string;
  tool: string;
  reason: AskedKind;
  /** A command with its subcommand ("git push"), or the folder outside the chat's own that may be changed. */
  only?: string;
  place: { folder: string } | { chat: string };
  /** What the tool was when it was allowed. A tool that changed since is asked about again. */
  definition?: string;
}

/** What a waiting approval says about the call: which tool, why it asks, and what "Always allow here" would allow. */
export interface AskedCall {
  tool: string;
  app?: string;
  /** The name the list of apps shows for it, when that is another one than its key. */
  appShownAs?: string;
  reason: AskReason;
  /** The path, address, program or name the reason is about. */
  about?: string;
  /** How many files nobody could bring back. `about` is one of them, or the folder when everything in it would be lost. */
  lost?: { count: number; isWhole: boolean };
  /** The tool of FLUJO's own app that it is, so the question stands in the words of a person. */
  own?: AskedFlujoTool;
  /** Who does the work of the automation it is about, by name. */
  who?: string;
  /** What starts that automation from then on. */
  start?: TriggerConfig;
  /** The helper this call asks, as the agent calls it. */
  helper?: string;
  /** This computer asks about it in every chat, so nobody can allow it for good. */
  isDemanded?: boolean;
  always?: PermissionScope;
}

/** A call that waits for a person, with what it asks. */
export type HeldToolCall = OpenAI.ChatCompletionMessageFunctionToolCall & { asks?: AskedCall };

/** What a person decided. `said` is what they wrote to the AI with a no. */
export interface ToolDecision {
  approved: boolean;
  said?: string;
}

export interface Permission extends PermissionScope {
  id: string;
  person: string;
  allowedAt: number;
}

/** A permission as a person sees it, with the shown name of the app. */
export interface PermissionView extends Pick<Permission, 'id' | 'app' | 'tool' | 'reason' | 'only' | 'allowedAt'> {
  place: { folder: string } | { chat: string; title: string };
}

export interface PermissionsAnswer {
  permissions: PermissionView[];
  /** This computer asks at least this often, whatever a chat says. */
  atLeast: ChosenLevel;
  /** Whether this person may change `atLeast`. */
  mayChangeAtLeast: boolean;
}
