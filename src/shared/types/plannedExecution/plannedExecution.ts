import get from 'lodash/get';
import type { AppProblem } from '@/shared/types/execution/errors';
import type { UsageTotals } from '@/shared/types/execution/events';
import type { WorkerRecoveryStatus } from './workerRecovery';
import type { ChatRun, ChatSetup, EndReason } from '@/shared/types/chatPage';
import { isAtMostDaily } from '@/utils/shared/cron';

/**
 * Planned Executions (#10): flows that run headlessly on triggers.
 *
 * A PlannedExecution binds ONE flow to ONE trigger. When the trigger fires,
 * the scheduler runs the flow via runFlow (ephemeral by default) with the
 * configured prompt plus a structured "trigger context" block describing what
 * fired (webhook payload, changed file, new poll items, ...).
 */

/** Events a file-watch trigger can react to. */
export type FileWatchEvent = 'add' | 'change' | 'unlink';

export interface ScheduleTriggerConfig {
  type: 'schedule';
  /** Standard 5/6-field cron pattern (croner syntax, seconds optional). */
  cron: string;
  /** IANA timezone (e.g. "Europe/Berlin"). Defaults to the server's local tz. */
  timezone?: string;
  /**
   * When true and FLUJO was closed while a run was due, run ONCE at startup.
   * Never replays every missed occurrence — one catch-up run at most.
   */
  catchUp?: boolean;
  /** Only every so many weeks, counted from the week of this day (YYYY-MM-DD). A pattern alone cannot say that. */
  everyWeeks?: { count: number; from: string };
}

export interface WebhookTriggerConfig {
  type: 'webhook';
  /** Shared secret required on every call (X-Flujo-Token header or ?token=). */
  token: string;
  /** Allow non-localhost callers. Off by default (single-user assumption). */
  allowExternal?: boolean;
}

export interface FileWatchTriggerConfig {
  type: 'file-watch';
  /** Directory (or single file) to watch. */
  path: string;
  /** Optional glob applied to paths inside the watched directory. */
  glob?: string;
  /** Which file events fire the flow. */
  events: FileWatchEvent[];
  /** Quiet window that batches a burst of events into one run. Default 2000. */
  debounceMs?: number;
}

/** Optional condition checked after a trigger fires, before admitting any work. */
export type AutomationAiGate =
  | { mode: 'llm-gate'; condition: string; modelId: string; maxCallsPerDay?: number }
  | { mode: 'flow-gate'; condition: string; flowId: string; maxCallsPerDay?: number };

/** Validate untrusted API/imported conditions without relying on TS types. */
export function validateAutomationAiGate(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return 'Invalid AI condition';
  const gate = value as Record<string, unknown>;
  if (gate.mode !== 'llm-gate' && gate.mode !== 'flow-gate') return 'Invalid AI checker type';
  if (typeof gate.condition !== 'string' || !gate.condition.trim()) return 'A condition is required for the AI to check';
  const id = gate.mode === 'llm-gate' ? gate.modelId : gate.flowId;
  if (typeof id !== 'string' || !id.trim()) return 'A model or flow is required to check the condition';
  if (gate.maxCallsPerDay !== undefined
    && (typeof gate.maxCallsPerDay !== 'number' || !Number.isSafeInteger(gate.maxCallsPerDay) || gate.maxCallsPerDay < 1)) {
    return 'Maximum AI checks per day must be a positive whole number';
  }
  return null;
}

/** How an MCP poll result is evaluated to decide whether to fire (v2). */
export type McpPollEvaluate =
  /** Fire whenever the (normalized) tool result differs from the last poll. */
  | { mode: 'on-change' }
  /**
   * Treat part of the result as a list; fire when items with unseen ids
   * appear (the classic polling-cursor model).
   */
  | { mode: 'new-items'; itemsPath: string; idField: string }
  /**
   * Ask a pinned model whether the result satisfies a natural-language
   * condition. Costs one completion per (changed) poll — budget-capped.
   */
  | Extract<AutomationAiGate, { mode: 'llm-gate' }>
  /**
   * Let one of the user's FLOWS decide (ephemeral run): the flow gets the
   * condition + tool result and must answer with the same {"fire": …} JSON.
   * Strictly more powerful than llm-gate — the flow can use tools to verify.
   */
  | Extract<AutomationAiGate, { mode: 'flow-gate' }>;

export interface McpPollTriggerConfig {
  type: 'mcp-poll';
  serverName: string;
  toolName: string;
  args: Record<string, unknown>;
  /**
   * When to check, as a cron pattern (croner; 6-field form for seconds).
   * Always set on save; may be absent on configs saved before the cron
   * switch — those derive it from the legacy intervalMs at arm time.
   */
  cron?: string;
  timezone?: string;
  /** LEGACY (pre-cron): poll interval in ms. Superseded by `cron`. */
  intervalMs?: number;
  evaluate: McpPollEvaluate;
}

/**
 * Fire when an MCP server reports an event. FLUJO subscribes with the server,
 * which delivers signed webhooks to a local URL and retries until they are
 * accepted, so events survive either side being offline.
 */
export interface McpEventTriggerConfig {
  type: 'mcp-event';
  serverName: string;
  /**
   * Where events come from (#1401). Absent or 'events': the MCP events
   * extension over signed webhooks, which the server retries until accepted.
   * 'claude-channel': `notifications/claude/channel` messages on the open MCP
   * connection. Those have no acknowledgement or replay, so a message sent
   * while FLUJO or the server is off is lost.
   */
  source?: McpEventSource;
  /** An event name from the server's `events/list`. Unused for channel messages. */
  eventName: string;
  /**
   * How events arrive (MCP events extension): 'push' over a long-lived
   * `events/stream`, 'poll' with `events/poll`, or 'webhook' to a local URL.
   * The editor picks one the event offers. Absent means 'webhook', which is
   * what automations saved before the other modes existed use.
   */
  delivery?: McpEventDeliveryMode;
  /** Subscription arguments, as described by the event's `inputSchema`. */
  arguments?: Record<string, unknown>;
  /** Signing secret (`whsec_...`). Generated on save; never exported. */
  secret: string;
  /**
   * Optional conversation to steer (#1401). While it is running, an event is
   * added to it as a new message at its next safe point instead of starting a
   * run. When it is not running, the automation starts a run as usual.
   */
  steerConversationId?: string;
}

export type McpEventSource = 'events' | 'claude-channel';

export function mcpEventSource(trigger: Pick<McpEventTriggerConfig, 'source'>): McpEventSource {
  return trigger.source === 'claude-channel' ? 'claude-channel' : 'events';
}

export type McpEventDeliveryMode = 'push' | 'poll' | 'webhook';

export const MCP_EVENT_DELIVERY_MODES: readonly McpEventDeliveryMode[] = ['push', 'poll', 'webhook'];

export function mcpEventDelivery(trigger: Pick<McpEventTriggerConfig, 'delivery'>): McpEventDeliveryMode {
  return trigger.delivery === 'push' || trigger.delivery === 'poll' ? trigger.delivery : 'webhook';
}

/**
 * The modes an event offers (its `delivery` list in `events/list`), in FLUJO's
 * order of preference. Earlier drafts listed none and only knew webhooks.
 */
export function mcpEventDeliveryModes(offered: readonly string[] | undefined): McpEventDeliveryMode[] {
  if (!offered) return ['webhook'];
  return MCP_EVENT_DELIVERY_MODES.filter(mode => offered.includes(mode));
}

/**
 * FLUJO's choice when the user did not pick one. Push needs no reachable URL
 * and arrives at once. Poll works with every server. Webhook last: the spec
 * requires an `https` callback and lets servers refuse this computer's address.
 */
export function preferredMcpEventDelivery(offered: readonly string[] | undefined): McpEventDeliveryMode | undefined {
  return mcpEventDeliveryModes(offered)[0];
}

export interface UrlWatchTriggerConfig {
  type: 'url-watch';
  /** The http(s) resource to watch. */
  url: string;
  /** When to check, as a cron pattern (same editor as schedule triggers). */
  cron: string;
  timezone?: string;
}

/**
 * Flow-run event trigger (issue #116): fire when ANOTHER flow reaches a
 * terminal state. Lets one planned execution react to a different flow
 * completing or erroring — "run triage when X errors", "run B after A finishes"
 * — without any external glue. Delivery is in-process: a source run just
 * finished, so the process is up. Loop-safety is built in via an event-chain
 * depth cap (`maxChainDepth`), which a start keeps while it waits in line, plus
 * an optional cooldown (`minIntervalMs`).
 */
export interface FlowEventTriggerConfig {
  type: 'flow-event';
  /**
   * What upstream event to react to. EXACTLY ONE of the five must be set:
   *  - `executionId`  — a specific planned execution's runs (most precise).
   *  - `flowId`       — any run of a given flow (chat/API/manual/scheduled).
   *  - `flowName`     — same, matched by the flow's current name.
   *  - `personaId`    — any work of an agent with memory, whichever of its parts did it.
   *  - `topic`        — a `signal` node emission with this topic (issue #117):
   *                     a deterministic, mid-run event rather than a terminal
   *                     run. Free-form name (no registry), like a webhook id.
   */
  source: { flowId?: string; flowName?: string; personaId?: string; executionId?: string; topic?: string };
  /**
   * Which terminal statuses fire this trigger. Required for a flow/execution
   * source; ignored for a `topic` (signal) source, which has no completed/error
   * status (issue #117).
   */
  on?: Array<'completed' | 'error'>;
  /** Optional filter on the upstream run's final output text (or, for a topic
   *  source, on the signal's payload). */
  outputMatch?: { contains?: string; regex?: string };
  /**
   * Loop safety: refuse to fire once the event-chain depth reaches this many
   * hops (a `skipped` run is recorded instead). Default 100.
   */
  maxChainDepth?: number;
  /** Minimum gap between fires of THIS trigger, in ms (extra loop clamp). */
  minIntervalMs?: number;
}

export type TriggerConfig =
  | ScheduleTriggerConfig
  | WebhookTriggerConfig
  | FileWatchTriggerConfig
  | McpPollTriggerConfig
  | McpEventTriggerConfig
  | UrlWatchTriggerConfig
  | FlowEventTriggerConfig;

export type TriggerType = TriggerConfig['type'];

/** Read old tool-only conditions in the shared editor without losing them. */
export function automationAiGate(execution: Pick<PlannedExecution, 'trigger' | 'aiGate'>): AutomationAiGate | null {
  if (execution.aiGate !== undefined) return execution.aiGate;
  const trigger = execution.trigger;
  return trigger.type === 'mcp-poll'
    && (trigger.evaluate.mode === 'llm-gate' || trigger.evaluate.mode === 'flow-gate')
    ? trigger.evaluate : null;
}

/** The AIs it asks itself, without an agent: the one that does the work and the one that checks its condition. */
export function aisOfAutomation(execution: Pick<PlannedExecution, 'trigger' | 'aiGate' | 'modelId'>): string[] {
  const gate = automationAiGate(execution);
  return [...new Set([execution.modelId, gate?.mode === 'llm-gate' ? gate.modelId : undefined])].filter(id => typeof id === 'string').filter(Boolean);
}

/** The shared condition replaces the legacy watcher evaluator, never both. */
export function withoutLegacyAiGate(trigger: TriggerConfig): TriggerConfig {
  return trigger.type === 'mcp-poll'
    && (trigger.evaluate.mode === 'llm-gate' || trigger.evaluate.mode === 'flow-gate')
    ? { ...trigger, evaluate: { mode: 'on-change' } } : trigger;
}

/**
 * What to do when a trigger fires while a previous run for THIS execution is
 * still in flight (issue #121). Overlap is tracked per execution, not per
 * trigger, so the policy lives on PlannedExecution (below) rather than on each
 * TriggerConfig member.
 *  - 'queue'    (default) — the new start waits in line, on disk, and runs in
 *               order once the current run finishes. There is no limit.
 *  - 'skip'     — drop the new fire, recording a `skipped` run so the event
 *               stays auditable. App events and "Run now" wait instead.
 *  - 'parallel' — run concurrently; overlapping runs are allowed.
 *  - 'error'    — reject the new fire, recording an `error` run (and, for the
 *               webhook path, a 409 response).
 */
export type OverlapStrategy = 'skip' | 'queue' | 'parallel' | 'error';

/** Cross-Automation admission policy for a planned execution (issue #495). */
export type StartRestriction = 'unrestricted' | 'singleton' | 'exclusive';

export type StartRestrictions = Required<Pick<PlannedExecution, 'startRestriction' | 'superExclusive' | 'emergency'>>;

/**
 * An automation with all three restrictions named. One saved or sent in the form of an older FLUJO says
 * `exclusive: true` instead, which was "starts alone" and "holds the others back" in one.
 */
export function withStartRestrictions<T extends Partial<PlannedExecution>>(input: T): T & StartRestrictions {
  const { exclusive, ...automation } = input as T & { exclusive?: unknown };
  const isOldForm = exclusive === true && input.startRestriction === undefined;
  return {
    ...automation as T,
    startRestriction: isOldForm ? 'exclusive' : input.startRestriction ?? 'unrestricted',
    superExclusive: isOldForm || input.superExclusive === true,
    emergency: input.emergency === true,
  };
}

/** A run as the page shows it. */
export interface ShownRun extends RunRecord {
  /** Its chat is still there. */
  hasChat?: true;
}

/** What one automation did in a span of time. */
export interface RunsOfAutomation {
  id: string;
  count: number;
  /** The newest first, not always all of them. */
  runs: ShownRun[];
}

export const AUTOMATION_TELLS = ['always', 'problems', 'never'] as const;
export type AutomationTell = typeof AUTOMATION_TELLS[number];

/** An automation of an older version goes on as the person had it: its runs were chats, as those of one that asks always were, or it told nothing. */
export const tellOf = ({ tell, saveConversations, approvalPolicy }: Pick<PlannedExecution, 'tell' | 'saveConversations' | 'approvalPolicy'>): AutomationTell =>
  tell ?? (saveConversations || approvalPolicy === 'pause' || approvalPolicy === 'matters' ? 'always' : 'never');

const DAY_MS = 24 * 60 * 60_000;

/** When an automation asks, in the levels of a chat. */
export const POLICY_OF_LEVEL = { never: 'auto', matters: 'matters', looks: 'pause', ask: 'pause' } as const satisfies Record<ChatSetup['level'], PlannedExecution['approvalPolicy']>;

/** A run from its beginning until its record is there. */
export interface RunNow {
  runId: string;
  /** ISO time it began. */
  since: string;
  conversationId?: string;
  /** Its chat can be opened. */
  hasChat?: true;
  /** It waits for the answer of a person. Until then it is not over, and the next start has its turn after it. */
  asks?: true;
  /** It stands in the debugger until a person lets it go on there. */
  pausedInDebugger?: true;
  /** What its chat says that it waits for. */
  waits?: Pick<ChatRun, 'retryAt' | 'there' | 'waitsFor' | 'app' | 'automation' | 'agent'>;
}

/** One start of the day or the week is worth making up for. Of many a day the next one comes soon anyway. */
export const catchesUp = ({ catchUp, cron }: Pick<ScheduleTriggerConfig, 'catchUp' | 'cron'>): boolean => catchUp ?? isAtMostDaily(cron);

/** Whether it waits until the time a person chose. */
export const restsUntilLater = ({ pausedUntil }: Pick<PlannedExecution, 'pausedUntil'>, now = Date.now()): boolean =>
  pausedUntil !== undefined && Date.parse(pausedUntil) > now;

/** The end of a pause that leaves out this start and none after it. */
export const rightAfter = (start: string): string => new Date(Date.parse(start) + 1_000).toISOString();

/** Whether something else than a person may start it now. */
export const isSwitchedOn = (execution: Pick<PlannedExecution, 'enabled' | 'pausedUntil'>, now = Date.now()): boolean =>
  execution.enabled && !restsUntilLater(execution, now);

/** More than once a day: by its times, or by its last two runs when something else starts it. */
export function startsOften(trigger: TriggerConfig, runs: readonly Pick<RunRecord, 'firedAt'>[]): boolean {
  if (trigger.type === 'schedule') return !isAtMostDaily(trigger.cron);
  const [before, last] = runs.slice(-2);
  return last !== undefined && Date.parse(last.firedAt) - Date.parse(before.firedAt) < DAY_MS;
}

export interface PlannedExecution {
  id: string;
  /**
   * Immutable identity of this particular create lifecycle. Deleting and then
   * recreating the same public `id` produces a new generation, so durable
   * deliveries/history from the deleted lifecycle cannot deduplicate into it.
   * Absent only on legacy persisted rows, where the scheduler derives one
   * deterministically from `id` + `createdAt`.
   */
  generationId?: string;
  name: string;
  /**
   * Multi-user mode (#575): the person who last set this up (created it or
   * changed it). Server-authored; never taken from a request body. Automatic
   * runs pause while this person may not run things in the workspace, and
   * resume by themselves when they may again. Absent in single-user mode.
   */
  startedBy?: string;
  /** Optional user-assigned folder used to organize the execution browser. */
  folder?: string;
  /** Starred by the user, so it stands at the top of the list. */
  favorite?: boolean;
  enabled: boolean;
  /** Nothing starts before this time. A start planned for exactly then happens. */
  pausedUntil?: string;
  /** The flow to run when the trigger fires. Empty when an AI does the work. */
  flowId: string;
  /** The AI that does the work when no agent does. Another one stands in for it when it is gone, as in a chat. */
  modelId?: string;
  /** What the chat it was made in gives whoever answers there. */
  given?: Partial<Pick<ChatSetup, 'instructions' | 'apps' | 'options'>>;
  /** The folder it works in, `null` for none. Missing on older ones until FLUJO starts. */
  workFolder?: string | null;
  /**
   * Optional trusted Persona target. When present the scheduler admits work to
   * this Persona's durable mailbox and the claimed Behavior revision, not the
   * mutable `flowId`, is authoritative for execution. Absence keeps the legacy
   * direct-Flow path byte-compatible.
   */
  personaId?: string;
  /** Server-managed marker that permanently disables a deleted Persona target. */
  personaRetired?: true;
  /**
   * Nonidentifying tombstone left when the targeted Persona is anonymized.
   * Such executions are permanently disabled and must never fall back to the
   * legacy direct-Flow path.
   */
  personaArchived?: true;
  /** Optional Role Behavior slot selected for a Persona-targeted execution. */
  behaviorSlotKey?: string;
  /**
   * User prompt for the run. The trigger payload is appended as a fenced JSON
   * context block, so the prompt should describe what to DO with that context.
   */
  prompt: string;
  /** When its answers show up in the chat list and on the phone. Missing on automations of older versions: see `tellOf`. */
  tell?: AutomationTell;
  /**
   * What `tell` was before. When true, FLUJO keeps the chat of every run, also of
   * one that starts often and that nobody looked at.
   */
  saveConversations?: boolean;
  /**
   * What a HEADLESS run does when it reaches a tool that needs approval
   * (issue #115). A scheduled run has no interactive approver, so:
   *  - 'auto'  (default) — tools run without approval (today's behavior).
   *  - 'fail'  — fail fast: the run ends with a structured `needs_approval`
   *              outcome and the tool is NOT executed (no silent auto-approve,
   *              no hang).
   *  - 'pause' — persist the run (awaiting_tool_approval) so an external caller
   *              can resume it later via the approval inbox
   *              (GET/POST /api/approvals). Implies conversation mode so the
   *              paused state survives to be resumed.
   *  - 'matters' — the same, but only calls that matter ask, as in a chat that
   *              asks when it matters.
   */
  approvalPolicy?: 'auto' | 'fail' | 'pause' | 'matters';
  /**
   * Overlap policy when a fire arrives while a previous run for THIS execution
   * is still running (issue #121). Defaults to 'skip' (historical behavior)
   * when absent, so existing persisted configs keep working without migration.
   */
  overlapStrategy?: OverlapStrategy;
  /**
   * Incoming-run restriction. Unrestricted is the default. Singleton composes
   * with the non-parallel overlap policy; Exclusive waits for scheduler idle but
   * does not by itself block later starts.
   */
  startRestriction?: StartRestriction;
  /** Hold a workspace start barrier for this run after it is admitted. */
  superExclusive?: boolean;
  /**
   * At admission, take the workspace barrier and cancel all active conversations
   * in this workspace before starting. This is configuration, not an edit-time
   * action. Direct Flow cancellation is process-local; Persona cancellation is
   * durable through its dispatcher.
   */
  emergency?: boolean;
  /**
   * What NON-exclusive executions' fires do while an exclusive execution holds
   * (or is waiting to acquire) the scheduler-global lock (issue #171). Lives on
   * the exclusive execution's config and applies scheduler-wide.
   *  - 'queue' (default): defer non-exclusive fires (FIFO, bounded) until the
   *            exclusive lock releases, then run them.
   *  - 'skip' : drop the non-exclusive fire, recording a `skipped` run.
   *  - 'error': reject the non-exclusive fire, recording an `error` run (and,
   *             for the webhook path, a 423 Locked response).
   * Ignored when neither a Super-Exclusive barrier nor an Exclusive admission
   * reservation is active.
   */
  nonExclusiveBehavior?: 'queue' | 'skip' | 'error';
  /** Shared by all trigger types. null explicitly disables the condition. */
  aiGate?: AutomationAiGate | null;
  trigger: TriggerConfig;
  createdAt: string;
  updatedAt: string;
}

/**
 * Server-managed or trusted-target markers that keep a planned execution in
 * the Persona control plane. Own-property checks deliberately fail closed for
 * malformed imported/persisted rows instead of reviving their legacy Flow id.
 */
export function isPersonaControlledPlannedExecution(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return [
    'personaId',
    'behaviorSlotKey',
    'personaRetired',
    'personaArchived',
  ].some((field) => Object.prototype.hasOwnProperty.call(value, field));
}

/** Whether an agent with memory does this work or starts it. Such an agent lives in one workspace, so the work cannot be shared. */
export const isBoundToAgentWithMemory = (work: unknown): boolean =>
  isPersonaControlledPlannedExecution(work) || get(work, 'trigger.source.personaId') !== undefined;

/** The agent with memory it waits for. */
export const awaitedAgentWithMemory = ({ trigger }: Pick<PlannedExecution, 'trigger'>): string | undefined =>
  trigger.type === 'flow-event' ? trigger.source.personaId : undefined;

/** The agents with memory it cannot work without: the one that does the work and the one it waits for. */
export const agentsWithMemoryOf = (execution: Pick<PlannedExecution, 'personaId' | 'trigger'>): string[] =>
  [execution.personaId, awaitedAgentWithMemory(execution)].filter((id) => id !== undefined);

/** Envelope persisted at db/planned_executions.json. */
export interface PlannedExecutionsFile {
  version: 1;
  /** Global pause switch — when true nothing is armed. */
  paused: boolean;
  pausedAt?: string;
  /** All of them go on by themselves then: the amount for the month was spent. */
  goesOnAt?: string;
  executions: PlannedExecution[];
}

/** What started a run, so the page can say it in the reader's language. */
export interface RunCause {
  kind: TriggerFirePayload['kind'];
  /** The app, the agent or the signal it came from. */
  from?: string;
  /** What the app reported. */
  event?: string;
  /** How many files, entries, messages or events came together. */
  count?: number;
  /** What happened to the one file. */
  change?: FileWatchEvent;
  /** What a check of an app found. */
  found?: 'change' | 'new-entries' | 'condition';
  /** How the other agent ended. A signal has no end. */
  ended?: 'completed' | 'error';
  /** When a start that comes late was due. */
  due?: string;
}

/** Why a run did not happen or an automation cannot start. Anything else stands only in the English text beside it. */
export type AutomationReason =
  | { kind: 'changed' }
  | { kind: 'deleted' }
  /** A person cleared it while it waited. */
  | { kind: 'left-out' }
  | { kind: 'locked' }
  | { kind: 'still-running' }
  | { kind: 'waits-for-answer' }
  | { kind: 'flujo-closed' }
  | { kind: 'computer-slept' }
  /** A person paused it until later. */
  | { kind: 'paused' }
  | { kind: 'exclusive-run' }
  | { kind: 'condition-not-met'; because?: string }
  | { kind: 'condition-unanswered' }
  | { kind: 'condition-limit'; limit: number }
  | { kind: 'chain-limit'; limit: number }
  | { kind: 'person-may-not' }
  /** An app of the agent does not run, and the person of the automation may not start it. */
  | { kind: 'host-only' }
  /** The person it works for may not look at the watched folder. */
  | { kind: 'folder-not-allowed' }
  | { kind: 'agent-gone' }
  | { kind: 'folder-gone'; folder: string }
  | { kind: 'had-to-ask' }
  /** A person stopped it. */
  | { kind: 'stopped' }
  /** Its work ended as that of any chat does. The two below are such ends from before FLUJO kept this. */
  | { kind: 'ended'; error: EndReason; modelId?: string }
  | { kind: 'ai-signed-out'; modelId?: string }
  | { kind: 'ai-limit'; modelId?: string }
  | AppProblem
  /** The app is there, but the tool answered with an error. */
  | { kind: 'app-refused'; app: string }
  | { kind: 'events-lost' }
  | { kind: 'reconnecting' }
  | { kind: 'keeps-failing'; tries: number }
  | { kind: 'not-saved' }
  /** One start failed for a reason outside the automation, such as a full disk. Later ones come as before. */
  | { kind: 'goes-on' }
  /** The same, and FLUJO keeps trying this start. */
  | { kind: 'tries-again' }
  | { kind: 'website-status'; status: number }
  | { kind: 'website-silent' };

/** A problem with its English text for programs and the reason for the page. */
export class AutomationProblem extends Error {
  constructor(message: string, readonly reason: AutomationReason) {
    super(message);
    this.name = 'AutomationProblem';
  }
}

// 'capped' (issue #253): the run landed gracefully at a Process node's
// agentic-turn budget with a forced text-only summary — a success-like terminal
// state, distinct from 'error', so run history shows it apart from a failure.
export type RunRecordStatus = 'completed' | 'error' | 'skipped' | 'needs_approval' | 'capped';

/** Why a run stopped at a limit: a step used all its rounds, or the run kept
 *  passing between steps without tool work (#1701). Both end with a summary. */
export type RunCappedReason = 'maxTurns' | 'runLimit';

/** One entry in an execution's run history (ring buffer, newest last). */
export interface RunRecord {
  runId: string;
  /** Planned-execution generation that owns this durable Persona run. */
  executionGenerationId?: string;
  /** Conversation id of the run. An automation that never tells keeps no chat. */
  conversationId: string;
  firedAt: string;
  finishedAt?: string;
  status: RunRecordStatus;
  /** Set with status 'capped': which limit the run reached. */
  cappedReason?: RunCappedReason;
  /** It stands in the debugger until a person lets it go on there. */
  pausedInDebugger?: true;
  /** Set when a step ended without handing off, even after a reminder (#1701). */
  stalled?: true;
  /** FLUJO ended during the run. It was not started again by itself; "Run again" does that with the same data. */
  interrupted?: true;
  /** Starts of a timetable that nothing came of, in one record. */
  missed?: { count: number; from: string; to: string };
  /** Problems the run's steps reported with report_problem (#1701). */
  problemReports?: import('@/shared/types/execution/problemReport').ProblemReport[];
  /** A valid negative verdict consumes a watched change without running work. */
  conditionRejected?: boolean;
  /** What fired, in English for programs ("Schedule", "Webhook", ...). People read `cause`. */
  triggerSummary: string;
  /** Missing in records older than this field. */
  cause?: RunCause;
  /** See {@link TriggerFirePayload.changeId}. */
  changeId?: string;
  /** Final assistant output, truncated for storage. Surfaced in run history and
   *  carried on the flow-run event bus (FlowRunEvent.outputText) so downstream
   *  flow-event triggers can chain it explicitly. */
  outputText?: string;
  usage?: UsageTotals;
  /** Why the run was skipped or failed, in English for programs. People read `reason` when there is one. */
  error?: string;
  reason?: AutomationReason;
  /** Bounded Static MCP failure classification, retained even for ephemeral runs.
   * Does not include raw protocol results, arguments, or provider stacks. */
  errorDetails?: {
    type?: string;
    code?: string;
    name?: string;
    param?: string;
    status?: number;
  };
  /**
   * Set when a HEADLESS run hit a tool that needs approval (issue #115): the
   * run either failed fast (approvalPolicy 'fail') or is parked awaiting
   * approval ('pause'). Carries the pending tool call(s) so an approval inbox
   * can surface them. Metadata only — never tool arguments.
   */
  pendingApproval?: {
    /** The first tool that required approval (fail-fast convenience). */
    tool?: string;
    toolCallId?: string;
    /** All tool calls in the batch awaiting approval (id + name only). */
    pendingToolCalls?: Array<{ id: string; name: string }>;
  };
  /** Safe attribution stamped only after the Persona Activity was claimed. */
  personaId?: string;
  activityId?: string;
  behaviorRevisionId?: string;
  /** The Persona attribution triple was removed by the deletion policy. */
  personaArchived?: true;
}

/**
 * Per-execution mutable trigger state, persisted separately from the config so
 * routine updates never churn db/planned_executions.json.
 */
export interface PlannedExecutionState {
  /** Last time the schedule trigger fired (drives the catch-up check). */
  lastScheduledFireAt?: string;
  /** on-change: hash of the last seen tool result. */
  lastHash?: string;
  /** new-items: ids already seen. mcp-event: accepted event ids. */
  seenIds?: string[];
  /**
   * mcp-event: the server's cursor from the last accepted event (or a gap
   * notice). Sent on every subscribe, so a new or expired subscription
   * resumes where FLUJO stopped instead of "from now" (#1401). Push streams
   * and polls resume from it too.
   */
  eventCursor?: string;
  /**
   * mcp-event: which subscription (server, event, arguments) `eventCursor`
   * belongs to. A cursor from another subscription is never sent. Absent on
   * cursors saved before this field existed; those are still used.
   */
  eventCursorFor?: string;
  /** llm-gate: day stamp (YYYY-MM-DD) + count for the daily call cap. */
  llmCallsDay?: string;
  llmCallsCount?: number;
  /**
   * Commit-after-success (issue #75): number of consecutive times a DETECTED
   * change (on-change / new-items / url-watch) fired a run that did NOT
   * complete (crashed/errored). The baseline (lastHash/seenIds) is only
   * advanced once a fired run completes, so the change is retried; this
   * counter decides how long the next try waits. Reset to 0 on the first successful
   * delivery. Overlap skips do NOT count (the run was never attempted).
   */
  pendingFailures?: number;
  /** Which change those failures belong to, and when it is tried again. Another change does not wait. */
  pendingChange?: string;
  pendingRetryAt?: string;
}

/** What a trigger hands to the scheduler when it fires. */
export interface TriggerFirePayload {
  kind:
    | 'manual'
    | 'schedule'
    | 'schedule-catchup'
    | 'webhook'
    | 'file'
    | 'mcp-poll'
    | 'mcp-event'
    | 'url-watch'
    | 'flow-event';
  /** What fired, in English, stored on the RunRecord. */
  summary: string;
  /** Details of what fired, beyond `kind`. */
  cause?: RunCause;
  /** Which change of a watched page or tool this is. A check that finds it again joins the run that works on it. */
  changeId?: string;
  /** Structured data appended to the run prompt as a fenced JSON block. */
  context?: unknown;
  /**
   * Event-chain depth of the run this fire produces (issue #116). Organic runs
   * (schedule/webhook/file/poll/manual, or any chat/API run) are depth 0; a run
   * fired by a `flow-event` trigger reacting to a depth-N run is depth N+1. The
   * scheduler stamps it onto the emitted FlowRunEvent so `maxChainDepth` can
   * break runaway A→B→A loops. Distinct from runFlow's subflow `runDepth`.
   */
  chainDepth?: number;
  /**
   * Conversation id of the UPSTREAM run that triggered this fire (issue #214).
   * Set only for `flow-event`/signal chained fires; threaded into runFlow as
   * `parentRunId` so the produced conversation records its `parentConversationId`
   * and the chat sidebar can nest the real per-run tree (ap-01 run → ap-02 run →
   * ap-03 run) instead of collapsing every run onto its planned-execution.
   * Undefined for organic fires (schedule/webhook/file/poll/manual/chat).
   */
  parentConversationId?: string;
  /**
   * Trusted delivery identity for idempotent mailbox admission. Webhook bodies
   * cannot set this; adapters derive it from a delivery header or source event.
   */
  deliveryId?: string;
}

/** Live (non-persisted) status of an execution's armed trigger, for the UI. */
/** For whom an automation runs. Empty in a FLUJO with one person. */
export interface PeopleOfAutomation {
  /** The name of the person whose rights it has. */
  runsFor?: string;
  /** Nobody is recorded for this automation of a team, so it acts for the team's owners until somebody takes it over. */
  needsStarter?: true;
  /** Its starts wait: the person who set it up, or everybody the workspace belongs to, may not run things here now. */
  mayNotRun?: { who: 'starter' | 'owner'; name?: string; canTakeOver?: true };
}

export interface PlannedExecutionStatus {
  armed: boolean;
  workerRecovery?: WorkerRecoveryStatus;
  /**
   * When NOT armed, why — so the UI can show a truthful reason instead of a
   * bare "Not armed" (issue #118). 'paused' = the global pause switch gates
   * every trigger; 'disabled' = this execution's own enable toggle is off;
   * 'starting' = FLUJO is starting and arms it in a moment.
   * Undefined when armed, or when not armed for some other (error/idle) reason.
   */
  notArmedReason?: 'paused' | 'disabled' | 'starting';
  /** Next scheduled fire time (schedule triggers only). */
  nextRun?: string | null;
  /** Most recent trigger-level error (e.g. failed poll or watcher error). */
  lastTriggerError?: string;
  /** The same for the page, when the reason is known. */
  startProblem?: AutomationReason;
  /**
   * True while a run for this execution is in flight (overlap tracking). Lets
   * the UI show a live "Running…" state without opening the chat and without
   * waiting for the run to finish — issue #50.
   */
  running: boolean;
  /** Starts waiting in line: behind a run, or until the automation is on again. */
  waitingStarts?: number;
  /** ISO time the oldest waiting start joined the line. */
  oldestWaitingAt?: string;
  /** ISO time the in-flight run started, for a live elapsed timer. */
  runningSince?: string;
  /**
   * Id of the execution currently holding the scheduler-global exclusive lock
   * (issue #171), or undefined when no exclusive execution is active. The same
   * value is reported on every execution's status so the UI can render a
   * "blocked by exclusive" hint. When this execution IS the holder,
   * exclusiveHolderId === execution.id.
   */
  exclusiveHolderId?: string;
  /**
   * True when an exclusive execution is holding/awaiting the lock AND this
   * (non-exclusive) execution would be gated by it right now (issue #171).
   */
  blockedByExclusive?: boolean;
  /** The name of that other automation. */
  exclusiveHolderName?: string;
  /** A start or a run of this one waits for it right now. A run that waits does not count as `running`. */
  waitsForExclusive?: boolean;
}
