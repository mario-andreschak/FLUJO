import type { TranslationKey, Translator } from '@/frontend/i18n';
import type { ProblemReport } from '@/shared/types/execution/problemReport';
import { PROBLEM_REPORT_KINDS } from '@/shared/types/execution/problemReport';
import { readTicketEvent, type Ticket, type TicketEvent } from '@/shared/types/ticket';

export interface TicketText {
  title?: string;
  message: string;
}

const EVENT_LABELS = new Map<string, TranslationKey>([
  ['problem-report', 'tickets.label.problemReport'],
  ['saved-values', 'tickets.label.savedValues'],
  ['waiting-messages', 'tickets.label.waitingMessages'],
  ['owner-accounts', 'tickets.label.ownerAccounts'],
  ...PROBLEM_REPORT_KINDS.map((kind) => [kind, `automations.card.problem.kind.${kind}`] as const),
]);

function problemDetail({ systemDetail, detail }: ProblemReport, t: Translator): string {
  if (systemDetail?.kind === 'unanswered_question') return t('automations.card.problem.asked', { asked: systemDetail.asked });
  if (systemDetail?.kind !== 'step_circle') return detail;
  return systemDetail.step
    ? t('automations.card.problem.stepCircle', { step: systemDetail.step })
    : t('automations.card.problem.stepCircleUnnamed');
}

/** One reported problem in one line: what kind, whether the run went on, how often, and what was wrong. */
export function problemReportLine(report: ProblemReport, t: Translator): string {
  const facts = [
    t(`automations.card.problem.kind.${report.kind}`),
    t(report.canContinue ? 'automations.card.problem.wentOn' : 'automations.card.problem.stopped'),
    ...(report.count > 1 ? [t('automations.card.problem.times', { count: report.count })] : []),
  ].join(' · ');
  return `${facts}: ${problemDetail(report, t)}`;
}

export function ticketEventText(event: TicketEvent, t: Translator): Required<TicketText> {
  if (event.kind === 'saved-values-damaged') {
    return { title: t('tickets.savedValues.title'), message: t('tickets.savedValues.message', { file: event.file }) };
  }
  if (event.kind === 'waiting-messages-damaged') {
    return { title: t('tickets.waitingMessages.title'), message: t('tickets.waitingMessages.message', { file: event.file }) };
  }
  if (event.kind === 'owner-accounts-damaged') {
    return { title: t('tickets.ownerAccounts.title'), message: t('tickets.ownerAccounts.message', { file: event.file }) };
  }
  return {
    title: event.agent ? t('tickets.problem.title', { agent: event.agent }) : t('tickets.problem.titleUnnamed'),
    message: [
      t('tickets.problem.intro'),
      ...event.reports.map((report) => `- ${problemReportLine(report, t)}`),
      ...(event.leftOut ? [`- ${t('tickets.problem.notListed', { count: event.leftOut })}`] : []),
    ].join('\n'),
  };
}

/** What a ticket says to the reader: FLUJO's own tickets in the reader's language, every other ticket as written. */
export function ticketText(ticket: Ticket, t: Translator): TicketText {
  const event = readTicketEvent(ticket.event);
  return event ? ticketEventText(event, t) : { title: ticket.title, message: ticket.message };
}

/** What a delete of these tickets is called, for example "Problem in Inbox and 2 more". */
export function deletedTicketsName(tickets: readonly Ticket[], ids: readonly string[], t: Translator): string {
  const first = tickets.find(({ id }) => id === ids[0]);
  const { title, message } = first ? ticketText(first, t) : { title: undefined, message: ids[0] };
  const name = title || message;
  return ids.length > 1 ? t('trash.labelAndMore', { name, count: ids.length - 1 }) : name;
}

export function ticketOptionLabelText(label: string, isEvent: boolean, t: Translator): string {
  const key = isEvent && EVENT_LABELS.get(label);
  return key ? t(key) : label;
}

export function ticketLabelText(ticket: Ticket, label: string, t: Translator): string {
  return ticketOptionLabelText(label, Boolean(readTicketEvent(ticket.event)), t);
}
