import { DatabaseSync } from 'node:sqlite';
import { FactoryWorkflow, contentDigest, type VerificationGate, type VerificationResult } from 'flujo-factory/workflows';

/** What FLUJO, as the board's supervisor, reads and writes about test runs that FACTORY's own tools do not offer. */

/** The board is written beside this thread and locked for moments. A look that failed then would count as a lost run, and the test would run twice. */
const BOARD_IS_BUSY_MS = 10_000;

/**
 * The process that runs a test, when this FLUJO started it. After a restart the number on the board may belong to
 * another program by now, so it is not given then.
 */
export function runnerOf(database: string, runId: string): number | undefined {
  const board = new DatabaseSync(database, { readOnly: true, timeout: BOARD_IS_BUSY_MS });
  let body: unknown;
  try { body = board.prepare('SELECT body FROM workflow_runs WHERE id=?').get(runId)?.body; } finally { board.close(); }
  const run = typeof body === 'string' ? JSON.parse(body) as { pid?: number | null; startedAt: number } : undefined;
  return run?.pid && run.startedAt >= Date.now() - process.uptime() * 1_000 ? run.pid : undefined;
}

/** Sends a task back to its builder because of a test that cannot run. */
export function recordFailedTest(database: string, candidateId: string, gate: VerificationGate, given: { runId: string; reason: string }): VerificationResult {
  const workflow = new FactoryWorkflow(database);
  try {
    const result: VerificationResult = {
      ...given,
      outcome: 'failed',
      candidateRef: workflow.candidate(candidateId).manifestRef,
      gateDigest: contentDigest(gate),
      environment: { platform: process.platform, architecture: process.arch, node: process.version },
      diagnosticsRef: workflow.artifacts.putJSON({ stdout: '', stderr: '' }).ref,
    };
    workflow.recordVerification(candidateId, gate.id, result);
    return result;
  } finally { workflow.close(); }
}
