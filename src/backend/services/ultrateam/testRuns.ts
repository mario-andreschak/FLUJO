import type { DatabaseSync } from 'node:sqlite';
import { FactoryWorkflow, contentDigest, type VerificationGate, type VerificationResult } from 'flujo-factory/workflows';

/** What FLUJO, as the board's supervisor, reads and writes about test runs that FACTORY's own tools do not offer. */

function withBoard<T>(database: string, use: (workflow: FactoryWorkflow) => T): T {
  const workflow = new FactoryWorkflow(database);
  try { return use(workflow); } finally { workflow.close(); }
}

/**
 * The process that runs a test, when this FLUJO started it. After a restart the number on the board may belong to
 * another program by now, so it is not given then.
 */
export function runnerOf(database: string, runId: string): number | undefined {
  const row = withBoard(database, (workflow) => (workflow as unknown as { db: DatabaseSync }).db.prepare('SELECT body FROM workflow_runs WHERE id=?').get(runId)) as { body: string } | undefined;
  const run = row && JSON.parse(row.body) as { pid?: number | null; startedAt: number };
  return run?.pid && run.startedAt >= Date.now() - process.uptime() * 1_000 ? run.pid : undefined;
}

/** Sends a task back to its builder because of a test that could give no result of its own. */
export function recordTestResult(database: string, candidateId: string, gate: VerificationGate, given: { runId: string; outcome: 'failed' | 'timed_out'; reason: string }): VerificationResult {
  return withBoard(database, (workflow) => {
    const result: VerificationResult = {
      ...given,
      candidateRef: workflow.candidate(candidateId).manifestRef,
      gateDigest: contentDigest(gate),
      environment: { platform: process.platform, architecture: process.arch, node: process.version },
      diagnosticsRef: workflow.artifacts.putJSON({ stdout: '', stderr: '' }).ref,
    };
    workflow.recordVerification(candidateId, gate.id, result);
    return result;
  });
}
