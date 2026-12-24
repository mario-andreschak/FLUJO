import { createLogger } from '@/utils/logger';
import { getConversationStates } from '../conversationStateRegistry';
import type { SharedState, ToolDefinition } from '../types';
import type { NodeRef } from '@/shared/types/execution/events';
import { isProblemReportKind, PROBLEM_REPORT_KINDS, type ProblemReport } from '@/shared/types/execution/problemReport';

/**
 * The synthetic `report_problem` tool (#1701 plan PR 8a).
 *
 * A run nobody watches (a schedule, a trigger, a sub-agent, an MCP or internal
 * call) had no way to say what blocked it: a missing file, a failing sign-in,
 * a tool that returns nothing. This tool records that on the run, so the owner
 * sees it afterwards. Like `todo` it is deterministic (fixed name, text and
 * schema) so the tool block stays byte-identical, and it answers every call
 * with one fixed reply. It is offered by the conversation's origin, which never
 * changes, so the tool list never flips within a conversation.
 */

const log = createLogger('backend/execution/flow/handlers/reportProblemTool');

export const REPORT_PROBLEM_TOOL_NAME = 'report_problem';

/** Origins whose runs nobody watches while they run. */
const UNWATCHED_ORIGINS = new Set(['schedule', 'trigger', 'subflow', 'mcp', 'internal']);

/** Distinct problems kept per run; a repeat raises the count of the one already kept. */
const MAX_REPORTS_PER_RUN = 20;
export const MAX_DETAIL_CHARS = 2000;

export const REPORT_PROBLEM_REPLY =
  'Reported. The owner sees this after the run. Continue with what you can still do; ' +
  'if nothing can go on, end this step and say what is blocked.';

export function isReportProblemToolName(name: string): boolean {
  return name === REPORT_PROBLEM_TOOL_NAME;
}

/**
 * Whether a step gets the tool: the conversation began unattended, and it is
 * not a meeting, a Persona step or an extension run, which report through
 * their own channels.
 */
export function offersReportProblem(state: Pick<SharedState,
  'source' | 'meetingParticipant' | 'personaAttribution' | 'executionExtensionContext' | 'executionExtensionOwned'>): boolean {
  return UNWATCHED_ORIGINS.has(state.source ?? '')
    && !state.meetingParticipant
    && !state.personaAttribution
    && !state.executionExtensionContext
    && !state.executionExtensionOwned;
}

export function buildReportProblemTool(): ToolDefinition {
  return {
    name: REPORT_PROBLEM_TOOL_NAME,
    description:
      'Tell the owner of this run about a problem you cannot fix yourself. Nobody reads this ' +
      'conversation while it runs; the report is saved with the run. Use it for missing input, ' +
      'a sign-in or key that fails, a tool that errors or returns nothing useful, a broken ' +
      'environment, or a task that is unclear. Do not include passwords, keys or tokens. ' +
      'After reporting, continue with what you can still do.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: [...PROBLEM_REPORT_KINDS],
          description: 'What kind of problem it is.',
        },
        detail: {
          type: 'string',
          description: 'What is wrong and what you tried, in one or two sentences.',
        },
        can_continue: {
          type: 'boolean',
          description: 'True when you can still finish part of the task without a fix.',
        },
      },
      required: ['kind', 'detail', 'can_continue'],
    },
  };
}

const SECRET_PATTERNS: RegExp[] = [
  /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S{6,}/gi,
  /\b[A-Za-z0-9+_-]{40,}={0,2}/g,
];

/** Masks values that look like keys or tokens; a report is shown to people and saved. */
export function maskSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((masked, pattern) => masked.replace(pattern, '[hidden]'), text);
}

/** Adds a report to a run's list: a repeat raises the count, a full list counts what it left out. */
export function addProblemReport(state: Pick<SharedState, 'problemReports' | 'problemReportsLeftOut'>, report: Omit<ProblemReport, 'count' | 'reportedAt'>, now = new Date()): void {
  const reports = state.problemReports ?? [];
  const same = reports.find((existing) => existing.kind === report.kind && existing.detail === report.detail);
  if (same) {
    same.count += 1;
    same.canContinue = report.canContinue;
  } else if (reports.length < MAX_REPORTS_PER_RUN) {
    reports.push({ ...report, reportedAt: now.toISOString(), count: 1 });
  } else {
    state.problemReportsLeftOut = (state.problemReportsLeftOut ?? 0) + 1;
  }
  state.problemReports = reports;
}

export interface ReportProblemContext {
  conversationId?: string;
  /** The logical run: finds the live run when it saves no conversation (a scheduled run that keeps none). */
  runId?: string;
  node?: NodeRef;
}

/** The live run a report belongs to: by its conversation, else by its run id. */
export function liveRunState(ctx: Pick<ReportProblemContext, 'conversationId' | 'runId'>): SharedState | undefined {
  const states = getConversationStates();
  if (ctx.conversationId) {
    const byConversation = states.get(ctx.conversationId);
    if (byConversation) return byConversation;
  }
  if (!ctx.runId) return undefined;
  for (const state of states.values()) if (state.logicalRunId === ctx.runId) return state;
  return undefined;
}

export interface ReportProblemOutcome {
  success: boolean;
  data?: string;
  error?: string;
}

/** Records one report on the live run. Never throws. */
export async function executeReportProblemTool(
  args: Record<string, unknown>,
  ctx: ReportProblemContext,
): Promise<ReportProblemOutcome> {
  if (!isProblemReportKind(args?.kind)) {
    return { success: false, error: `"kind" must be one of: ${PROBLEM_REPORT_KINDS.join(', ')}.` };
  }
  const detail = typeof args.detail === 'string' ? maskSecrets(args.detail.trim()).slice(0, MAX_DETAIL_CHARS) : '';
  if (!detail) return { success: false, error: '"detail" must say what is wrong.' };
  const state = liveRunState(ctx);
  if (!state) return { success: false, error: 'Problem reports are not available in this run.' };
  const report = { kind: args.kind, detail, canContinue: args.can_continue !== false, ...(ctx.node?.nodeId ? { nodeId: ctx.node.nodeId } : {}) };
  addProblemReport(state, report);
  log.info('Run reported a problem', { conversationId: ctx.conversationId, kind: report.kind, canContinue: report.canContinue });
  return { success: true, data: REPORT_PROBLEM_REPLY };
}
