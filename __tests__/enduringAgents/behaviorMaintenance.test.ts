import {
  BEHAVIOR_MAINTENANCE_DIAGNOSIS_LEASE_MS,
  DEFAULT_BEHAVIOR_AUTO_ROLLBACK_COOLDOWN_MS,
  activeAutoRollbackCooldownsByRevision,
  admitBehaviorMaintenanceRun,
  admitMissedBehaviorMaintenanceRuns,
  diagnoseBehaviorMaintenanceRun,
  executeBehaviorMaintenanceRun,
  reconcileBehaviorMaintenanceRuns,
  recordBehaviorMaintenanceDiagnosis,
} from '@/backend/services/enduringAgents/behaviorMaintenance';
import { getBehaviorProposal } from '@/backend/services/enduringAgents/behaviorLearning';
import {
  getBehaviorRevision,
  getBehaviorMaintenanceRun,
  listBehaviorMaintenanceRuns,
  saveBehaviorMaintenanceRun,
  savePersonaActivity,
} from '@/backend/services/enduringAgents/store';
import { createPersonaFromRole } from './fixtures/personaFactory';
import {
  BehaviorMaintenanceRunSchema,
  type BehaviorOutcomeMetric,
  type PersonaActivity,
  type PersonaActivityOutcomeResolution,
} from '@/shared/types/enduringAgent';
import { runWithWorkspace } from '@/utils/workspace';

let workspaceSequence = 0;

function inFreshWorkspace<T>(task: () => T): T {
  workspaceSequence += 1;
  return runWithWorkspace(
    'behavior-maintenance-' + process.pid + '-' + workspaceSequence,
    task,
  );
}

async function setupPersona() {
  const bundle = await createPersonaFromRole({
    name: 'Maintenance Persona',
    autonomyLevel: 'propose_overrides',
    idempotencyKey: 'maintenance-persona',
  });
  const binding = bundle.behaviorBindings.find((candidate) => candidate.slotKey === 'primary');
  if (!binding) throw new Error('Expected a primary Behavior binding.');
  const revision = await getBehaviorRevision(binding.activeRevisionId);
  if (!revision) throw new Error('Expected a primary Behavior revision.');
  return { persona: bundle.persona, revision };
}

function activity(input: {
  id: string;
  personaId: string;
  behaviorRevisionId: string;
  now: number;
  status?: 'completed' | 'error' | 'cancelled';
  resolution?: PersonaActivityOutcomeResolution;
  nextAction?: string;
  producer?: string;
}): PersonaActivity {
  const status = input.status ?? 'completed';
  const resolution = input.resolution ?? (status === 'error' ? 'failed' : 'succeeded');
  return {
    schemaVersion: 2,
    id: input.id,
    personaId: input.personaId,
    kind: 'assignment',
    status,
    source: { kind: 'assignment', sourceId: 'work_' + input.id },
    behaviorId: 'behavior_' + input.personaId,
    behaviorRevisionId: input.behaviorRevisionId,
    outcome: {
      schemaVersion: 1,
      resolution,
      ...(resolution === 'failed' ? { blockerKind: 'unknown' as const } : {}),
      summary: 'Sanitized Activity outcome.',
      ...(input.nextAction ? { nextAction: input.nextAction } : {}),
      decisionSource: 'engine',
      evidenceRefs: [{
        kind: 'activity',
        id: input.id,
        ...(input.producer ? { producer: input.producer } : {}),
      }],
      decidedAt: input.now,
    },
    createdAt: input.now,
    startedAt: input.now,
    updatedAt: input.now,
    completedAt: input.now,
    ...(status === 'error' ? { error: 'Sanitized Activity execution error.' } : {}),
  };
}

async function persistActivity(value: PersonaActivity): Promise<void> {
  await savePersonaActivity(value);
}

describe('Behavior automatic-rollback cooldown policy', () => {
  it('uses the latest active expiry for an exact Persona revision', () => {
    const now = 10_000;
    const metric = (input: Partial<BehaviorOutcomeMetric>): BehaviorOutcomeMetric => ({
      id: 'outcome_default',
      personaId: 'persona_a',
      activatedRevisionId: 'revision_a',
      proposalId: 'proposal_default',
      verdict: 'rolled_back',
      autoRollbackAt: now - 50,
      ...input,
    } as unknown as BehaviorOutcomeMetric);
    const cooldowns = activeAutoRollbackCooldownsByRevision([
      metric({ id: 'outcome_old', proposalId: 'proposal_old', autoRollbackAt: now - 75 }),
      metric({ id: 'outcome_new', proposalId: 'proposal_new', autoRollbackAt: now - 25 }),
      metric({ id: 'outcome_other', personaId: 'persona_b', autoRollbackAt: now - 1 }),
      metric({ id: 'outcome_regressed', verdict: 'regressed', autoRollbackAt: undefined }),
    ], 'persona_a', now, 100);

    expect([...cooldowns.entries()]).toEqual([['revision_a', {
      activatedRevisionId: 'revision_a',
      proposalId: 'proposal_new',
      metricId: 'outcome_new',
      autoRollbackAt: now - 25,
      cooldownUntil: now + 75,
    }]]);
    expect(activeAutoRollbackCooldownsByRevision([
      metric({ autoRollbackAt: now - 100 }),
    ], 'persona_a', now, 100).size).toBe(0);
  });
});

describe('Behavior maintenance lifecycle', () => {
  it('never admits cancelled Activities', async () => {
    await inFreshWorkspace(async () => {
      const setup = await setupPersona();
      const now = Date.now();
      const cancelled = activity({
        id: 'activity_cancelled',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now,
        status: 'cancelled',
        resolution: 'unknown',
      });
      await persistActivity(cancelled);

      await expect(admitBehaviorMaintenanceRun(cancelled, now)).resolves.toBeNull();
      expect(await listBehaviorMaintenanceRuns(setup.persona.id)).toEqual([]);
    });
  });

  it('atomically coalesces concurrent admission into one active run', async () => {
    await inFreshWorkspace(async () => {
      const setup = await setupPersona();
      const now = Date.now();
      const completed = activity({
        id: 'activity_concurrent',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now,
      });
      await persistActivity(completed);

      const [left, right] = await Promise.all([
        admitBehaviorMaintenanceRun(completed, now),
        admitBehaviorMaintenanceRun(completed, now),
      ]);

      expect(left?.id).toBe(right?.id);
      expect(left?.state).toBe('queued');
      expect(await listBehaviorMaintenanceRuns(setup.persona.id)).toHaveLength(1);
    });
  });

  it('admits once at a start what ended right before FLUJO did, and nothing for older work', async () => {
    await inFreshWorkspace(async () => {
      const setup = await setupPersona();
      const now = Date.now(), personaId = setup.persona.id, behaviorRevisionId = setup.revision.id;
      await persistActivity(activity({ id: 'activity_long_ago', personaId, behaviorRevisionId, now: now - 30 * 24 * 60 * 60_000 }));
      await admitMissedBehaviorMaintenanceRuns(now);
      expect(await listBehaviorMaintenanceRuns(personaId)).toEqual([]);

      await persistActivity(activity({ id: 'activity_before', personaId, behaviorRevisionId, now: now - 2_000 }));
      await persistActivity(activity({ id: 'activity_last', personaId, behaviorRevisionId, now: now - 1_000 }));
      await admitMissedBehaviorMaintenanceRuns(now);
      await admitMissedBehaviorMaintenanceRuns(now);
      const runs = await listBehaviorMaintenanceRuns(personaId);
      expect(runs.map(({ sourceActivityIds, state }) => [sourceActivityIds, state])).toEqual([[['activity_last', 'activity_before'], 'queued']]);
    });
  });

  it('claims, diagnoses, and terminalizes a run idempotently', async () => {
    await inFreshWorkspace(async () => {
      const setup = await setupPersona();
      const now = Date.now();
      const completed = activity({
        id: 'activity_diagnosed',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now,
      });
      await persistActivity(completed);
      const admitted = await admitBehaviorMaintenanceRun(completed, now);
      if (!admitted) throw new Error('Expected maintenance admission.');

      const diagnosed = await executeBehaviorMaintenanceRun(admitted.id, {
        now: now + 1,
        diagnose: async (claimed) => {
          expect(claimed).toMatchObject({
            state: 'diagnosing',
            attempts: 1,
            diagnosisLeaseId: expect.any(String),
          });
          expect(await getBehaviorMaintenanceRun(claimed.id)).toMatchObject({
            state: 'diagnosing',
            diagnosisLeaseId: claimed.diagnosisLeaseId,
          });
          return { action: 'no_change', reasonCode: 'focused_test_no_change' };
        },
      });
      expect(diagnosed).toMatchObject({
        state: 'completed',
        action: 'no_change',
        reasonCode: 'focused_test_no_change',
        attempts: 1,
        completedAt: now + 1,
      });
      expect(diagnosed?.diagnosisLeaseId).toBeUndefined();

      const repeated = await executeBehaviorMaintenanceRun(admitted.id, { now: now + 2 });
      expect(repeated).toEqual(diagnosed);
    });
  });

  it('recovers an expired diagnosis lease after restart without duplicating the run', async () => {
    await inFreshWorkspace(async () => {
      const setup = await setupPersona();
      const now = Date.now();
      const completed = activity({
        id: 'activity_restart',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now,
      });
      await persistActivity(completed);
      const admitted = await admitBehaviorMaintenanceRun(completed, now);
      if (!admitted) throw new Error('Expected maintenance admission.');
      await saveBehaviorMaintenanceRun(BehaviorMaintenanceRunSchema.parse({
        ...admitted,
        state: 'diagnosing',
        diagnosisLeaseId: 'maintlease_stale',
        diagnosisLeaseExpiresAt: now + BEHAVIOR_MAINTENANCE_DIAGNOSIS_LEASE_MS,
        reasonCode: 'diagnosis_in_progress',
        attempts: 1,
      }));

      const restartedAt = now + BEHAVIOR_MAINTENANCE_DIAGNOSIS_LEASE_MS + 1;
      await reconcileBehaviorMaintenanceRuns(setup.persona.id, restartedAt);
      const recovered = await getBehaviorMaintenanceRun(admitted.id);
      expect(recovered).toMatchObject({
        state: 'completed',
        action: 'no_change',
        reasonCode: 'goal_achieved_no_reusable_lesson',
        attempts: 2,
      });
      expect(await listBehaviorMaintenanceRuns(setup.persona.id)).toHaveLength(1);
    });
  });

  it('fails closed for externally tainted evidence and malformed claims', async () => {
    await inFreshWorkspace(async () => {
      const setup = await setupPersona();
      const now = Date.now();
      const tainted = activity({
        id: 'activity_tainted',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now,
        status: 'error',
        resolution: 'failed',
        producer: 'external_untrusted',
      });
      await persistActivity(tainted);
      const admitted = await admitBehaviorMaintenanceRun(tainted, now);
      if (!admitted) throw new Error('Expected maintenance admission.');

      await expect(diagnoseBehaviorMaintenanceRun(admitted)).resolves.toEqual({
        action: 'needs_human_diagnosis',
        reasonCode: 'external_untrusted_evidence',
      });
      await expect(executeBehaviorMaintenanceRun(admitted.id, { now: now + 1 }))
        .resolves.toMatchObject({
          state: 'completed',
          action: 'needs_human_diagnosis',
          reasonCode: 'external_untrusted_evidence',
        });
    });
  });

  it('repairs a legacy queued shadow admission before admitting a later window', async () => {
    await inFreshWorkspace(async () => {
      const setup = await setupPersona();
      const now = Date.now();
      const first = activity({
        id: 'activity_legacy_shadow_one',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now,
      });
      await persistActivity(first);
      const firstRun = await admitBehaviorMaintenanceRun(first, now);
      if (!firstRun) throw new Error('Expected queued maintenance admission.');
      const legacySourceActivityIds = [...firstRun.sourceActivityIds];
      const legacyDigest = firstRun.sourceWindowDigest;
      await saveBehaviorMaintenanceRun(BehaviorMaintenanceRunSchema.parse({
        ...firstRun,
        state: 'queued',
        reasonCode: 'shadow_admission_only',
        action: undefined,
        completedAt: undefined,
      }));

      const second = activity({
        id: 'activity_legacy_shadow_two',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now: now + 1,
      });
      await persistActivity(second);
      const secondRun = await admitBehaviorMaintenanceRun(second, now + 1);

      expect(await getBehaviorMaintenanceRun(firstRun.id)).toMatchObject({
        id: firstRun.id,
        state: 'completed',
        reasonCode: 'shadow_admission_only',
        action: 'no_change',
        sourceActivityIds: legacySourceActivityIds,
        sourceWindowDigest: legacyDigest,
        baseRevisionId: firstRun.baseRevisionId,
        createdAt: firstRun.createdAt,
        updatedAt: now + 1,
        completedAt: now + 1,
      });
      expect(secondRun).toMatchObject({
        state: 'queued',
        reasonCode: 'diagnosis_pending',
      });
      expect(secondRun?.id).not.toBe(firstRun.id);
      expect(await listBehaviorMaintenanceRuns(setup.persona.id)).toHaveLength(2);
    });
  });

  it('compacts an aged awaiting-review run without changing its proposal or audit metadata', async () => {
    await inFreshWorkspace(async () => {
      const setup = await setupPersona();
      const now = Date.now();
      const reusableLesson = 'Verify the focused change before reporting success.';
      const first = activity({
        id: 'activity_review_first',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now,
        status: 'error',
        resolution: 'failed',
        nextAction: reusableLesson,
      });
      const second = activity({
        id: 'activity_review_second',
        personaId: setup.persona.id,
        behaviorRevisionId: setup.revision.id,
        now: now + 1,
        status: 'error',
        resolution: 'failed',
        nextAction: reusableLesson,
      });
      await persistActivity(first);
      await persistActivity(second);
      const admitted = await admitBehaviorMaintenanceRun(second, now + 1);
      if (!admitted) throw new Error('Expected maintenance admission.');

      await expect(diagnoseBehaviorMaintenanceRun(admitted)).resolves.toEqual({
        action: 'instruction_behavior_candidate',
        reasonCode: 'repeated_reusable_instruction_lesson',
        instruction: reusableLesson,
      });
      const awaitingReview = await executeBehaviorMaintenanceRun(admitted.id, { now: now + 2 });
      if (!awaitingReview) throw new Error('Expected review-pending maintenance run.');
      expect(awaitingReview).toMatchObject({
        state: 'awaiting_review',
        action: 'instruction_behavior_candidate',
        relatedProposalIds: [expect.any(String)],
      });
      expect(awaitingReview.completedAt).toBeUndefined();

      const proposalId = awaitingReview.relatedProposalIds[0];
      const proposalBefore = await getBehaviorProposal(proposalId);
      expect(proposalBefore).toMatchObject({
        id: proposalId,
        personaId: setup.persona.id,
        status: 'awaiting_approval',
        evidenceRefs: expect.arrayContaining([
          expect.objectContaining({ kind: 'activity', id: first.id }),
          expect.objectContaining({ kind: 'activity', id: second.id }),
        ]),
        auditTrail: expect.arrayContaining([
          expect.objectContaining({ action: 'proposed' }),
        ]),
      });

      await reconcileBehaviorMaintenanceRuns(setup.persona.id, now + 400 * 24 * 60 * 60 * 1_000);
      expect(await getBehaviorMaintenanceRun(admitted.id)).toEqual(awaitingReview);
      expect(await getBehaviorProposal(proposalId)).toEqual(proposalBefore);
    });
  });
});
