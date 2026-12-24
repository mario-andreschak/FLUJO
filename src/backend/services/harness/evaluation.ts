import type { HARNESS_REASONS, HarnessCandidate, HarnessCase, HarnessProbe } from '@/shared/types/harness';

/** "4,182", "4'182" and 4 182 with a narrow or no-break space are all the number 4182. */
const withoutDigitGroups = (text: string) => text.replace(/(\d)[,'\u2019\u00a0\u202f\u2009](?=\d{3}(?!\d))/g, '$1');
const comparable = (text: string) => withoutDigitGroups(text).normalize('NFKC').toLowerCase();

export function scoreHarnessOutput(example: HarnessCase, output: string) {
  const normalized = comparable(output);
  const includes = (value: string) => normalized.includes(comparable(value));
  const missing = example.required.filter(value => !includes(value));
  const violations = example.forbidden.filter(includes);
  return {
    quality: example.required.length ? (example.required.length - missing.length) / example.required.length : 1,
    compliance: violations.length ? 0 : 1,
    missing,
    violations,
  };
}

export function harnessMetrics(candidate: HarnessCandidate, split: HarnessCase['split']) {
  const probes = candidate.probes.filter(probe => probe.split === split);
  return {
    count: probes.length,
    quality: probes.length ? probes.reduce((sum, probe) => sum + probe.quality, 0) / probes.length : 0,
    compliance: probes.length ? probes.reduce((sum, probe) => sum + probe.compliance, 0) / probes.length : 0,
    promptChars: candidate.prompt.length,
  };
}

/** Preserve trade-offs instead of hiding compliance inside a scalar reward. */
export function harnessFrontier(candidates: HarnessCandidate[]): HarnessCandidate[] {
  return candidates.filter(candidate => {
    const value = harnessMetrics(candidate, 'train');
    return !candidates.some(other => {
      const metric = harnessMetrics(other, 'train');
      return metric.quality >= value.quality && metric.compliance >= value.compliance
        && metric.promptChars <= value.promptChars
        && (metric.quality > value.quality || metric.compliance > value.compliance || metric.promptChars < value.promptChars);
    });
  });
}

export function noProbeRegressions(baseline: HarnessProbe[], candidate: HarnessProbe[]): boolean {
  return baseline.length > 0 && baseline.length === candidate.length && baseline.every(before => {
    const after = candidate.find(item => item.caseId === before.caseId && item.split === before.split);
    return after && after.quality >= before.quality && after.compliance === 1;
  });
}

/** Selection sees training only. Tie-breaking is fixed before any holdout is run. */
export function selectHarnessCandidate(candidates: HarnessCandidate[]): HarnessCandidate {
  const baseline = candidates[0];
  const train = baseline.probes.filter(probe => probe.split === 'train');
  const eligible = candidates.filter(candidate => candidate.id === baseline.id || noProbeRegressions(
    train, candidate.probes.filter(probe => probe.split === 'train'),
  ));
  return [...harnessFrontier(eligible)].sort((a, b) => {
    const x = harnessMetrics(a, 'train'), y = harnessMetrics(b, 'train');
    return Math.min(y.quality, y.compliance) - Math.min(x.quality, x.compliance)
      || (y.quality + y.compliance) - (x.quality + x.compliance)
      || x.promptChars - y.promptChars
      || candidates.indexOf(a) - candidates.indexOf(b);
  })[0] ?? baseline;
}

/** `checked` says how many new examples stand behind the decision; without any it only shows that the learned ones work. */
export function decideHarnessAdoption(baseline: HarnessCandidate, selected: HarnessCandidate) {
  const reasons: Array<typeof HARNESS_REASONS[number]> = [];
  const same = baseline.id === selected.id || baseline.prompt === selected.prompt;
  const of = (candidate: HarnessCandidate, split: HarnessCase['split']) => candidate.probes.filter(probe => probe.split === split);
  if (same) reasons.push('present-is-best');
  if (!noProbeRegressions(of(baseline, 'train'), of(selected, 'train'))) reasons.push('worse-on-learned');
  const checks = of(baseline, 'holdout');
  if ((checks.length || of(selected, 'holdout').length) && !noProbeRegressions(checks, of(selected, 'holdout'))) reasons.push('worse-on-new');
  const before = harnessMetrics(baseline, 'train'), after = harnessMetrics(selected, 'train');
  if (!same && !(after.quality > before.quality || after.compliance > before.compliance || after.promptChars < before.promptChars)) reasons.push('no-gain');
  const eligible = reasons.length === 0;
  return { eligible, reasons: eligible ? ['better' as const] : reasons, checked: checks.length };
}
