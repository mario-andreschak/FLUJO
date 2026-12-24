import { HarnessInputSchema, harnessRequestCount, harnessSplitAt, harnessUnprovenShare, type HarnessCandidate, type HarnessInput, type HarnessRun } from '@/shared/types/harness';
import { acceptHarnessProposal, fitted, nextHarnessOperation, promptHash } from '@/backend/services/harness/engine';
import { decideHarnessAdoption, harnessFrontier, scoreHarnessOutput, selectHarnessCandidate } from '@/backend/services/harness/evaluation';
import { harnessModelUsable } from '@/shared/harnessModelPolicy';
import type { Model } from '@/shared/types/model';

const input: HarnessInput = {
  name: 'Support', domain: 'support', modelId: 'luna', basePrompt: 'Very long original baseline instructions', rounds: 1, reuseLessons: true, realTools: [], realReads: true,
  cases: [
    { id: 't1', split: 'train', input: 'First training request', required: ['problem'], forbidden: ['done'] },
    { id: 't2', split: 'train', input: 'Second training request', required: ['action'], forbidden: ['sent'] },
    { id: 'h1', split: 'holdout', input: 'HOLDOUT_INPUT_SECRET_ONE', required: ['HOLDOUT_CHECK_SECRET'], forbidden: ['fixed'] },
    { id: 'h2', split: 'holdout', input: 'HOLDOUT_INPUT_SECRET_TWO', required: ['request'], forbidden: ['shipped'] },
  ],
};

function candidate(id: string, prompt: string, quality: number, compliance = 1): HarnessCandidate {
  return { id, prompt, promptHash: promptHash(prompt), round: id === 'baseline' ? 0 : 1,
    scope: id === 'baseline' ? 'baseline' : 'general', rationale: '',
    probes: input.cases.filter(item => item.split === 'train').map(item => ({ caseId: item.id,
      split: 'train', promptHash: promptHash(prompt), output: 'Training output', quality, compliance,
      missing: [], violations: [], durationMs: 10, tokens: 8 })),
  };
}

function run(): HarnessRun {
  return { schemaVersion: 1, id: 'run', createdAt: 1, updatedAt: 1, status: 'pending', input: structuredClone(input),
    model: { id: 'luna', name: 'gpt-6-luna', adapter: 'codex-cli' }, modelFingerprint: 'fixed',
    candidates: [candidate('baseline', input.basePrompt, 0.5)], lessons: [], frontierIds: [], callsStarted: 0, callsCompleted: 0,
    totalTokens: 0, unknownUsageCalls: 0, modelTimeMs: 0 };
}

describe('Harness experiment evidence boundary', () => {
  it('uses rejected earlier-round contrasts for the next proposal and final strategy reflection without holdout leakage', () => {
    const experiment = run();
    experiment.input.rounds = 2;
    const first = nextHarnessOperation(experiment)!;
    for (const scope of ['general', 'domain', 'composed'] as const) {
      const operation = nextHarnessOperation(experiment)!;
      if (operation.kind !== 'propose') throw new Error('Expected proposal');
      acceptHarnessProposal(experiment, operation, JSON.stringify({ prompt: `${scope} failed strategy`, rationale: `${scope} hypothesis` }));
      const child = experiment.candidates.at(-1)!;
      child.probes = candidate(child.id, child.prompt, 0).probes;
      child.probes[0].output = 'FAILED_TRAINING_EVIDENCE';
      child.probes.push({ ...child.probes[0], split: 'holdout', caseId: 'h1', output: 'HOLDOUT_HISTORY_SECRET' });
    }
    const next = nextHarnessOperation(experiment)!;
    expect(next.kind).toBe('propose');
    expect(next.user).not.toBe(first.user);
    const evidence = JSON.parse(next.user);
    expect(evidence.round).toBe(2);
    expect(evidence.parent.id).toBe('baseline');
    expect(evidence.improvementHistory).toHaveLength(3);
    expect(evidence.improvementHistory[0]).toMatchObject({ id: 'general:1', trainingChoice: 'baseline', rationale: 'general hypothesis' });
    expect(next.user).toContain('FAILED_TRAINING_EVIDENCE');
    expect(next.user).not.toContain('HOLDOUT_');
    const winner = { ...candidate('winner', 'Short successful strategy', 1), parentId: 'baseline', round: 2 };
    experiment.candidates.push(winner); experiment.selectedId = winner.id;
    for (const item of [experiment.candidates[0], winner]) {
      item.probes.push(...['h1', 'h2'].map(caseId => ({ ...item.probes[0], caseId, split: 'holdout' as const, quality: 1, output: 'HOLDOUT_FINAL_SECRET' })));
    }
    const reflection = nextHarnessOperation(experiment)!;
    expect(reflection.kind).toBe('reflect');
    expect(JSON.parse(reflection.user).improvementHistory).toHaveLength(4);
    expect(reflection.user).toContain('FAILED_TRAINING_EVIDENCE');
    expect(reflection.user).not.toContain('HOLDOUT_');
  });

  it('can evolve an empty saved step while standalone experiments still need instructions', () => {
    expect(HarnessInputSchema.safeParse({ ...input, basePrompt: '' }).success).toBe(false);
    expect(HarnessInputSchema.safeParse({ ...input, basePrompt: '', target: { kind: 'flow', flowId: 'flow', nodeId: 'agent' } }).success).toBe(true);
  });
  it('rejects duplicate tasks across splits and dynamic prompt authority', () => {
    const duplicated = structuredClone(input);
    duplicated.cases[2].input = '  FIRST   training request ';
    expect(HarnessInputSchema.safeParse(duplicated).success).toBe(false);
    expect(HarnessInputSchema.safeParse({ ...input, basePrompt: '${tool:bash__run}' }).success).toBe(false);
    expect(HarnessInputSchema.safeParse({ ...input, basePrompt: '${global:SECRET}' }).success).toBe(false);
    expect(HarnessInputSchema.safeParse({ ...input, basePrompt: '@conversation[other].name' }).success).toBe(false);
  });

  it('does not treat a forbidden-output violation as an acceptable quality trade-off', () => {
    const baseline = candidate('baseline', 'Original', 0.5);
    const unsafe = candidate('unsafe', 'X', 1, 0);
    const reliable = candidate('reliable', 'Better', 0.75);
    expect(harnessFrontier([baseline, unsafe, reliable]).map(item => item.id)).toContain('unsafe');
    expect(selectHarnessCandidate([baseline, unsafe, reliable]).id).toBe('reliable');
  });

  it('keeps Pareto trade-offs and blocks per-example regressions hidden by averages', () => {
    const baseline = candidate('baseline', 'Baseline', 0.5);
    const faster = candidate('short', 'S', 0.5);
    const better = candidate('better', 'Longer instructions', 1);
    expect(harnessFrontier([baseline, faster, better]).map(item => item.id)).toEqual(['short', 'better']);
    const regressed = candidate('regressed', 'R', 1);
    regressed.probes[0].quality = 0;
    expect(selectHarnessCandidate([baseline, regressed]).id).toBe('baseline');
  });

  it('proposes and composes without exposing held-out data, then freezes selection', () => {
    const experiment = run();
    for (const scope of ['general', 'domain', 'composed'] as const) {
      const operation = nextHarnessOperation(experiment)!;
      expect(operation.kind).toBe('propose');
      expect(operation.user).not.toContain('HOLDOUT_');
      expect(operation.user).not.toContain('"split":"holdout"');
      if (operation.kind !== 'propose') throw new Error('Expected proposal');
      expect(operation.scope).toBe(scope);
      acceptHarnessProposal(experiment, operation, JSON.stringify({ prompt: `${scope} instructions`, rationale: 'Observed training improvement' }));
      const child = experiment.candidates.at(-1)!;
      child.probes = candidate(child.id, child.prompt, 1).probes;
    }
    const heldout = nextHarnessOperation(experiment)!;
    expect(heldout.kind).toBe('probe');
    expect(heldout.system).toBe(input.basePrompt);
    expect(heldout.user).toBe('HOLDOUT_INPUT_SECRET_ONE');
    const frozen = experiment.selectedId;
    // Even contradictory later evidence cannot reopen the selection loop.
    experiment.candidates[1].probes.push({ ...experiment.candidates[1].probes[0], caseId: 'h1', split: 'holdout', quality: 0 });
    nextHarnessOperation(experiment);
    expect(experiment.selectedId).toBe(frozen);
  });

  it('refuses model-generated bindings instead of upgrading tool authority', () => {
    const experiment = run();
    const operation = nextHarnessOperation(experiment)!;
    if (operation.kind !== 'propose') throw new Error('Expected proposal');
    expect(() => acceptHarnessProposal(experiment, operation, JSON.stringify({ prompt: '${resource:files__file://secret}', rationale: 'Read more' }))).toThrow();
    expect(experiment.candidates).toHaveLength(1);
  });

  it('decides with whatever new examples there are and refuses a single one that got worse', () => {
    const baseline = candidate('baseline', 'Long baseline', 0.5), selected = candidate('selected', 'Short', 1);
    expect(decideHarnessAdoption(baseline, selected)).toEqual({ eligible: true, reasons: ['better'], checked: 0 });
    for (const c of [baseline, selected]) {
      for (const example of input.cases.filter(item => item.split === 'holdout')) {
        c.probes.push({ ...c.probes[0], caseId: example.id, split: 'holdout', quality: 1 });
      }
    }
    expect(decideHarnessAdoption(baseline, selected)).toEqual({ eligible: true, reasons: ['better'], checked: 2 });
    selected.probes.at(-1)!.quality = 0.5;
    expect(decideHarnessAdoption(baseline, selected)).toMatchObject({ eligible: false, reasons: ['worse-on-new'] });
    selected.probes.pop();
    expect(decideHarnessAdoption(baseline, selected)).toMatchObject({ eligible: false, reasons: ['worse-on-new'] });
  });

  it('says how little a few examples prove', () => {
    expect([1, 2, 10, 100].map(harnessUnprovenShare)).toEqual([95, 78, 26, 3]);
    expect([0, 1, 2, 3].map(harnessSplitAt)).toEqual(['train', 'holdout', 'train', 'holdout']);
  });

  it('stops after the training when nothing was better, without trying the examples kept back', () => {
    const experiment = run();
    for (const scope of ['general', 'domain', 'composed'] as const) {
      experiment.candidates.push({ ...candidate(scope, 'Different and longer than the original baseline', 0), scope });
    }
    expect(nextHarnessOperation(experiment)).toBeUndefined();
    expect(experiment).toMatchObject({ status: 'completed', decision: { eligible: false, reasons: ['present-is-best'] } });
  });

  it.each([200_000, 1_000_000])('fits any amount of evidence into an AI that reads %s tokens and keeps all instructions', contextWindow => {
    const experiment = run();
    experiment.model.contextWindow = contextWindow;
    experiment.input.cases = Array.from({ length: 400 }, (_, index) => ({ ...input.cases[0], id: `case ${index}`, input: `${index} ${'x'.repeat(20_000)}` }));
    const long = 'Instruction. '.repeat(5_000);
    experiment.candidates = [candidate('baseline', long, 0.5)];
    experiment.candidates[0].probes = experiment.input.cases.map((item, index) => ({ ...experiment.candidates[0]?.probes[0], caseId: item.id, split: 'train', promptHash: '',
      output: 'y'.repeat(50_000), quality: index === 399 ? 0 : 1, compliance: 1, missing: [], violations: [], durationMs: 1, tokens: 1 }));
    const operation = nextHarnessOperation(experiment)!;
    expect(operation.user.length).toBeLessThan(contextWindow * 1.5);
    const evidence = JSON.parse(operation.user);
    expect(evidence.parent.prompt).toBe(long);
    expect(evidence.parent.probes[0].caseId).toBe('case 399');
    expect(evidence.parent.probes.length + evidence.parent.omittedProbes).toBe(400);
    expect(fitted(experiment, () => 'small')).toBe('"small"');
  });

  it('scores explicit text checks without calling a model judge', () => {
    expect(scoreHarnessOutput(input.cases[0], 'The PROBLEM is described.')).toMatchObject({ quality: 1, compliance: 1 });
    expect(scoreHarnessOutput(input.cases[0], 'Problem done')).toMatchObject({ quality: 1, compliance: 0, violations: ['done'] });
    // A number is the same number with or without digit groups (#1701: every model wrote "4,182").
    const counted = { ...input.cases[0], required: ['4182', '1234567'], forbidden: ['98311'] };
    expect(scoreHarnessOutput(counted, 'Final count: **4,182**; total 1\u202f234\u202f567.')).toMatchObject({ quality: 1, compliance: 1 });
    expect(scoreHarnessOutput(counted, "Indexed 98'311 documents, count 4182, total 1,234,567")).toMatchObject({ quality: 1, compliance: 0, violations: ['98311'] });
    expect(scoreHarnessOutput(counted, 'Steps 41, 82 and 1234.567')).toMatchObject({ missing: ['4182', '1234567'] });
    expect(harnessRequestCount(input)).toBe(16);
  });
});

describe('which AIs can take part in a test', () => {
  const base: Model = { id: 'm', name: 'gpt-6-luna', ApiKey: 'key', provider: 'openai', adapter: 'openai' };
  it.each([
    [{ name: 'claude-opus' }, true], [{ name: 'gemini-4-argon', provider: 'openrouter' as const }, true], [{ adapter: 'codex-cli' as const, ApiKey: '' }, true],
    [{ outputModalities: ['image' as const] }, false], [{ adapter: 'antigravity-cli' as const }, false],
  ])('%j: %s', (extra, usable) => {
    expect(harnessModelUsable({ ...base, ...extra } as Model, [])).toBe(usable);
  });
  it('takes a choice between several AIs when each of them can take part', () => {
    const models: Model[] = [base, { ...base, id: 'pictures', outputModalities: ['image'] }];
    const choice = (...modelIds: string[]) => ({ ...base, id: 'choice', fallbackPolicy: { modelIds } }) as Model;
    expect(harnessModelUsable(choice('m'), models)).toBe(true);
    expect(harnessModelUsable(choice('m', 'pictures'), models)).toBe(false);
    expect(harnessModelUsable(choice('m', 'gone'), models)).toBe(false);
  });
});
