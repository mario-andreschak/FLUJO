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
  /** Whether the model said it could keep going without a fix. */
  canContinue: boolean;
  /** The step that reported it. */
  nodeId?: string;
  /** First report of this problem in the run (ISO time). */
  reportedAt: string;
  /** How often the same problem was reported in this run. */
  count: number;
}

export function isProblemReportKind(value: unknown): value is ProblemReportKind {
  return typeof value === 'string' && (PROBLEM_REPORT_KINDS as readonly string[]).includes(value);
}
