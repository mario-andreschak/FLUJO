/**
 * A problem a model reported during a run nobody watches (#1701), through the
 * `report_problem` tool. Saved with the run so the owner sees it afterwards.
 */
export const PROBLEM_REPORT_KINDS = [
  'missing_input',
  'credential',
  'tool_failure',
  'environment',
  'unclear_task',
  'other',
] as const;

export type ProblemReportKind = typeof PROBLEM_REPORT_KINDS[number];

export interface ProblemReport {
  kind: ProblemReportKind;
  /** What blocks the run, in the model's words, with secrets masked. */
  detail: string;
  /** A host message the app translates instead of showing `detail`. */
  systemDetail?:
    | { kind: 'step_circle'; step?: string }
    | { kind: 'unanswered_question'; asked: string };
  /** Whether the model said it could keep going without a fix. */
  canContinue: boolean;
  /** The step that reported it. */
  nodeId?: string;
  /** First report of this problem in the run (ISO time). */
  reportedAt: string;
  /** How often the same problem was reported in this run. */
  count: number;
}

/** Characters of a report's detail kept in run history, which keeps many runs. */
const HISTORY_DETAIL_CHARS = 500;

const shortened = (text: string): string => text.length > HISTORY_DETAIL_CHARS ? `${text.slice(0, HISTORY_DETAIL_CHARS)}…` : text;

/** Reports as run history keeps them: the same reports with shorter details. */
export function problemReportsForHistory(reports: readonly ProblemReport[]): ProblemReport[] {
  return reports.map(({ systemDetail, ...report }) => ({
    ...report,
    detail: shortened(report.detail),
    ...(systemDetail ? {
      systemDetail: systemDetail.kind === 'unanswered_question' ? { ...systemDetail, asked: shortened(systemDetail.asked) } : systemDetail,
    } : {}),
  }));
}

export function isProblemReportKind(value: unknown): value is ProblemReportKind {
  return typeof value === 'string' && (PROBLEM_REPORT_KINDS as readonly string[]).includes(value);
}
