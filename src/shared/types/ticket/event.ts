import { isProblemReportKind, type ProblemReport } from '@/shared/types/execution/problemReport';

/**
 * What happened, for a ticket FLUJO files itself. The page says it in the
 * reader's language; the title and message saved beside it are the English
 * wording for programs that read tickets.
 */
export type TicketEvent =
  | { kind: 'problem-report'; agent?: string; reports: ProblemReport[]; leftOut?: number }
  | { kind: 'saved-values-damaged'; file: string }
  | { kind: 'waiting-messages-damaged'; file: string }
  | { kind: 'owner-accounts-damaged'; file: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isProblemReport = (value: unknown): value is ProblemReport => isRecord(value)
  && isProblemReportKind(value.kind) && typeof value.detail === 'string'
  && typeof value.canContinue === 'boolean' && typeof value.count === 'number';

/** The event of a saved ticket, or nothing when this FLUJO cannot tell it, so the saved text is shown instead. */
export function readTicketEvent(value: unknown): TicketEvent | undefined {
  if (!isRecord(value)) return undefined;
  if ((value.kind === 'saved-values-damaged' || value.kind === 'waiting-messages-damaged' || value.kind === 'owner-accounts-damaged') && typeof value.file === 'string') {
    return { kind: value.kind, file: value.file };
  }
  if (value.kind !== 'problem-report' || !Array.isArray(value.reports) || !value.reports.every(isProblemReport)) return undefined;
  return {
    kind: value.kind,
    reports: value.reports,
    ...(typeof value.agent === 'string' ? { agent: value.agent } : {}),
    ...(typeof value.leftOut === 'number' ? { leftOut: value.leftOut } : {}),
  };
}
