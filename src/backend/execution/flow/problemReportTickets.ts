// Files the problems a run nobody watched reported as one ticket per conversation (#1701).
import { personaNameOfState } from '@/backend/services/flow/listedAgents';
import { createLogger } from '@/utils/logger';
import type { ProblemReport, ProblemReportKind } from '@/shared/types/execution/problemReport';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/problemReportTickets');

export const PROBLEM_REPORT_TICKET_LABEL = 'problem-report';
const MAX_MESSAGE_CHARS = 4000;

const KIND_WORDS: Record<ProblemReportKind, string> = {
  missing_input: 'Missing input',
  credential: 'Sign-in or key',
  tool_failure: 'Tool failed',
  environment: 'Environment',
  unclear_task: 'Unclear task',
  other: 'Other',
};

/** The English text saved with the ticket; the page says the same from the reports, in the reader's language. */
export function problemTicketMessage(reports: readonly ProblemReport[], leftOut = 0): string {
  const lines = reports.map((report) => {
    const facts = [KIND_WORDS[report.kind], report.canContinue ? 'it went on' : 'it could not go on', report.count > 1 ? `${report.count} times` : '']
      .filter(Boolean).join(' · ');
    return `- ${facts}: ${report.detail}`;
  });
  const more = leftOut > 0 ? [`- Other problems not listed: ${leftOut}`] : [];
  const text = ['A run nobody was watching reported problems it could not fix itself:', ...lines, ...more].join('\n');
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS - 1)}…` : text;
}

/**
 * After a saved top-level run, files its problem reports as one ticket per
 * conversation, or rewrites that ticket when the run reports again. Unsaved
 * runs (Quick Chat, tests of agents, scheduled runs that keep no conversation)
 * have nothing to link to; their reports stay on the run and in run history.
 * Never throws and never delays the run's answer.
 */
export async function fileProblemReportTicket(state: SharedState): Promise<void> {
  const reports = state.problemReports;
  if (!reports?.length || state.ephemeral || state.parentRunId || (state.runDepth ?? 0) > 0) return;
  const conversationId = state.conversationId;
  if (!conversationId) return;
  try {
    const { ticketService } = await import('@/backend/services/ticket');
    const flowName = (await personaNameOfState(state)) ?? state.statisticsFlowName ?? state.flowSnapshot?.name;
    const result = await ticketService.upsertConversationTicket({
      conversationId,
      label: PROBLEM_REPORT_TICKET_LABEL,
      labels: [PROBLEM_REPORT_TICKET_LABEL, ...new Set(reports.map((report) => report.kind))],
      title: (flowName ? `Problem in ${flowName}` : 'Problem in a run nobody was watching').slice(0, 120),
      message: problemTicketMessage(reports, state.problemReportsLeftOut),
      source: 'host',
      ...(state.flowId ? { flowId: state.flowId } : {}),
      ...(reports[0].nodeId ? { nodeId: reports[0].nodeId.slice(0, 128) } : {}),
    }, {
      kind: 'problem-report',
      reports,
      ...(flowName ? { agent: flowName } : {}),
      ...(state.problemReportsLeftOut ? { leftOut: state.problemReportsLeftOut } : {}),
    });
    if (!result.success) log.warn('Problem reports were kept on the run but no ticket was filed', { conversationId, error: result.error });
  } catch (error) {
    log.warn('Problem reports were kept on the run but no ticket was filed', { conversationId, error });
  }
}
