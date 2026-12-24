import { promises as fs } from 'fs';
import path from 'path';
import process from 'process';
import { fileURLToPath } from 'url';

const PERSONA_SOAK_EVIDENCE_SCHEMA_VERSION = 2;
/** A nearest-rank p95 of fewer samples per day is just their largest value. */
const MIN_DAILY_LATENCY_SAMPLES = 20;
const MAX_DAILY_APPEND_P95_MS = 150;
/** A day whose append p95 reaches the limit is measured again; a pause of a shared machine does not repeat. */
const MAX_DAILY_APPEND_ATTEMPTS = 3;
/** Many days that need measuring again are a pattern, not a pause: at most one in ten, rounded up. */
const MAX_REMEASURED_DAY_SHARE = 0.1;

const nearestRankP95 = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];

// Re-derive each day's kept append p95 from its raw measurements, so a report
// cannot keep a low figure it never measured or measure again without cause.
// Release commits before #1697 recorded only the kept p95; their reassessment
// checks that figure alone.
function appendAttemptErrors(metric, samplesPerDay) {
  const attempts = metric.eventAppendAttempts;
  if (attempts === undefined) return [];
  if (!Array.isArray(attempts) || attempts.length === 0 || attempts.length > MAX_DAILY_APPEND_ATTEMPTS) {
    return [`day ${metric.day} must record 1 to ${MAX_DAILY_APPEND_ATTEMPTS} append measurements`];
  }
  const sampleOk = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  if (attempts.some(attempt => !Array.isArray(attempt?.durationsMs)
    || attempt.durationsMs.length !== samplesPerDay
    || !attempt.durationsMs.every(sampleOk)
    || !sampleOk(attempt.gcPauseMs)
    || attempt.p95Ms !== nearestRankP95(attempt.durationsMs)
    || attempt.maxMs !== Math.max(...attempt.durationsMs))) {
    return [`day ${metric.day} append measurements do not match their raw samples`];
  }
  const errors = [];
  if (attempts.slice(0, -1).some(attempt => attempt.p95Ms < MAX_DAILY_APPEND_P95_MS)) {
    errors.push(`day ${metric.day} measured appends again after a p95 below ${MAX_DAILY_APPEND_P95_MS} ms`);
  }
  if (metric.eventAppendP95Ms !== Math.min(...attempts.map(attempt => attempt.p95Ms))) {
    errors.push(`day ${metric.day} must keep its lowest append p95`);
  }
  return errors;
}

// Independently enforce the producer's committed #489 numeric contracts.
// A report-authored "passed" label cannot override its measured daily values.
export function validatePersonaSoakNumericEvidence(report, mode) {
  const errors = [];
  const metrics = report?.metrics;
  if (!Array.isArray(metrics) || metrics.length === 0) return ['daily numeric measurements are missing'];
  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  for (const metric of metrics) {
    if (!metric || !['residentMemoryBytes', 'eventAppendP95Ms', 'recallP95Ms', 'recallPrecision'].every(key => finite(metric[key]))
      || metric.recallPrecision > 1) {
      return ['daily numeric measurements are missing or invalid'];
    }
  }
  const configuration = report?.runIdentity?.configuration;
  for (const field of ['recallSamplesPerDay', 'eventAppendSamplesPerDay']) {
    if (!Number.isInteger(configuration?.[field]) || configuration[field] < MIN_DAILY_LATENCY_SAMPLES) {
      errors.push(`${field} must be at least ${MIN_DAILY_LATENCY_SAMPLES}: a p95 of fewer samples is just the slowest one`);
    }
  }
  const daysWithAttempts = metrics.filter(metric => metric.eventAppendAttempts !== undefined).length;
  if (daysWithAttempts !== 0 && daysWithAttempts !== metrics.length) {
    errors.push('append measurements are recorded for some days but not others');
  } else if (errors.length === 0) {
    for (const metric of metrics) errors.push(...appendAttemptErrors(metric, configuration.eventAppendSamplesPerDay));
  }
  const first = metrics[0];
  const last = metrics.at(-1);
  if (last.recallPrecision < first.recallPrecision - 0.05) errors.push('recall precision dropped by more than five percentage points');
  if (last.recallP95Ms >= 150) errors.push('runtime recall p95 must be strictly below 150 ms');
  if (mode === 'smoke') return errors;

  const growth = last.residentMemoryBytes - first.residentMemoryBytes;
  // Reports without it come from a process that ran the soak alone and starts at about 256 MiB.
  const start = configuration.residentMemoryAtStartBytes ?? 256 * 1024 * 1024;
  const peak = Math.max(...metrics.map(metric => metric.residentMemoryBytes)) - start;
  if (growth > 256 * 1024 * 1024 || peak > 512 * 1024 * 1024) {
    errors.push(`resident-memory-bound contradicts daily measurements: growth=${growth}, peak above the start=${peak}`);
  }
  const median = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.5) - 1];
  const baseline = median(metrics.slice(0, 7).map(metric => metric.eventAppendP95Ms));
  const final = median(metrics.slice(-7).map(metric => metric.eventAppendP95Ms));
  if (final > Math.max(20, baseline * 2) || metrics.some(metric => metric.eventAppendP95Ms >= MAX_DAILY_APPEND_P95_MS)) {
    errors.push('flat-event-append-cost contradicts daily measurements');
  }
  const remeasuredDays = metrics.filter(metric => metric.eventAppendAttempts?.length > 1).length;
  const allowedRemeasuredDays = Math.ceil(metrics.length * MAX_REMEASURED_DAY_SHARE);
  if (remeasuredDays > allowedRemeasuredDays) {
    errors.push(`flat-event-append-cost: ${remeasuredDays} days needed measuring again; at most ${allowedRemeasuredDays} may`);
  }
  const caps = { mailboxItems: 500, activities: 200, flowDispatches: 200, leaseHistory: 50, behaviorCallPins: 200 };
  const activities = report?.runIdentity?.days * report?.runIdentity?.activitiesPerDay;
  if (!Number.isSafeInteger(activities) || activities <= 0) return [...errors, 'numeric workload size is invalid'];
  const totalCap = 2 * activities + 128;
  for (const metric of metrics) {
    for (const [field, limits] of [
      ['collectionCounts', Object.fromEntries(Object.keys(caps).map(key => [key, totalCap]))],
      ['collectionUncompactedCounts', caps],
    ]) {
      const counts = metric[field];
      if (!counts || Object.keys(counts).length !== Object.keys(limits).length
        || Object.entries(limits).some(([key, limit]) => !Number.isSafeInteger(counts[key]) || counts[key] < 0 || counts[key] > limit)) {
        errors.push(`bounded-detailed-runtime-state contradicts day ${metric.day} ${field}`);
      }
    }
  }
  return errors;
}

const CRITERION_IDS = [
  'unattended-runtime-throughput',
  'persisted-workload-reconciliation',
  'scheduled-fault-recovery',
  'recall-precision-stability',
  'runtime-scale-recall-latency',
  'bounded-detailed-runtime-state',
  'flat-event-append-cost',
  'runtime-event-continuity',
  'zero-split-brain',
  'zero-stranded-or-stuck',
  'resident-memory-bound',
  'learning-auto-rollback',
  'os-process-hard-crash-recovery',
];

const SMOKE_REQUIRED_IDS = new Set([
  'unattended-runtime-throughput',
  'persisted-workload-reconciliation',
  'recall-precision-stability',
  'runtime-scale-recall-latency',
  'runtime-event-continuity',
  'zero-split-brain',
  'zero-stranded-or-stuck',
]);

function parseArguments(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) throw new Error(`Unknown argument: ${argument}`);
    const equals = argument.indexOf('=');
    if (equals >= 0) {
      values.set(argument.slice(2, equals), argument.slice(equals + 1));
      continue;
    }
    const key = argument.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      values.set(key, '1');
    } else {
      values.set(key, value);
      index += 1;
    }
  }
  return values;
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyJsonValues(value) {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(hasOnlyJsonValues);
  if (isObject(value)) return Object.values(value).every(hasOnlyJsonValues);
  return false;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, stableValue(value[key])]),
    );
  }
  return value;
}

function stableStringify(value, space) {
  return JSON.stringify(stableValue(value), null, space);
}

async function readRequired(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    throw new Error(`Required soak artifact is missing: ${file} (${error.message})`);
  }
}

function validateCriterion(criterion, mode, errors) {
  if (!isObject(criterion)) {
    errors.push('criterion record is not an object');
    return;
  }
  if (!CRITERION_IDS.includes(criterion.id)) {
    errors.push(`unknown criterion id: ${criterion.id}`);
  }
  if (!['passed', 'failed', 'not_evaluated'].includes(criterion.status)) {
    errors.push(`${criterion.id}: invalid status`);
  }
  const expectedRequired = mode !== 'smoke' || SMOKE_REQUIRED_IDS.has(criterion.id);
  if (typeof criterion.required !== 'boolean') {
    errors.push(`${criterion.id}: required policy is missing`);
  } else if (criterion.required !== expectedRequired) {
    errors.push(`${criterion.id}: required policy does not match the registry`);
  }
  if (typeof criterion.summary !== 'string' || criterion.summary.length === 0) {
    errors.push(`${criterion.id}: summary is missing`);
  }
  if (!isObject(criterion.observed) || !hasOnlyJsonValues(criterion.observed)) {
    errors.push(`${criterion.id}: observed values are malformed`);
  }
  if (
    !isObject(criterion.threshold)
    || typeof criterion.threshold.description !== 'string'
    || criterion.threshold.description.length === 0
    || typeof criterion.threshold.source !== 'string'
    || criterion.threshold.source.length === 0
  ) {
    errors.push(`${criterion.id}: threshold contract is malformed`);
  }
  if (
    !isObject(criterion.provenance)
    || !Array.isArray(criterion.provenance.sources)
    || criterion.provenance.sources.length === 0
    || criterion.provenance.sources.some(
      source => typeof source !== 'string' || source.length === 0,
    )
    || (criterion.provenance.recordIds !== undefined
      && (!Array.isArray(criterion.provenance.recordIds)
        || criterion.provenance.recordIds.some(
          recordId => typeof recordId !== 'string' || recordId.length === 0,
        )))
  ) {
    errors.push(`${criterion.id}: provenance is malformed`);
  }
  if (
    criterion.status !== 'passed'
    && (typeof criterion.failureReason !== 'string' || criterion.failureReason.length === 0)
  ) {
    errors.push(`${criterion.id}: non-passing record has no failure reason`);
  }
  if (criterion.required && criterion.status !== 'passed') {
    errors.push(`${criterion.id}: required criterion is ${criterion.status}`);
  }
}

export async function validatePersonaSoakArtifacts({
  directory,
  expectedCommit,
  expectedMode,
}) {
  try {
    await fs.access(path.join(directory, 'persona-soak-source-error.json'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return validateUnchangedPersonaSoakArtifacts({ directory, expectedCommit, expectedMode });
  }
  throw new Error('Persona soak source verification failed; these artifacts cannot establish exact-commit acceptance.');
}

async function validateUnchangedPersonaSoakArtifacts({ directory, expectedCommit, expectedMode }) {
  const errors = [];
  const jsonPath = path.join(directory, 'persona-soak.json');
  const jsonlPath = path.join(directory, 'persona-soak.jsonl');
  const markdownPath = path.join(directory, 'persona-soak.md');
  const [jsonText, jsonlText, markdown] = await Promise.all([
    readRequired(jsonPath),
    readRequired(jsonlPath),
    readRequired(markdownPath),
  ]);

  let report;
  try {
    report = JSON.parse(jsonText);
  } catch (error) {
    throw new Error(`persona-soak.json is malformed: ${error.message}`);
  }
  if (jsonText !== `${stableStringify(report, 2)}\n`) {
    errors.push('persona-soak.json is not in deterministic canonical form');
  }
  if (
    report.schemaVersion !== PERSONA_SOAK_EVIDENCE_SCHEMA_VERSION
    || report.runIdentity?.schemaVersion !== PERSONA_SOAK_EVIDENCE_SCHEMA_VERSION
  ) {
    errors.push(
      `unsupported or missing evidence schema version; expected ${PERSONA_SOAK_EVIDENCE_SCHEMA_VERSION}`,
    );
  }
  const identity = report.runIdentity;
  if (!isObject(identity)) {
    errors.push('run identity is missing');
  } else {
    if (identity.commitSha !== expectedCommit) {
      errors.push(`commit mismatch: expected ${expectedCommit}, observed ${identity.commitSha}`);
    }
    if (identity.mode !== expectedMode) {
      errors.push(`mode mismatch: expected ${expectedMode}, observed ${identity.mode}`);
    }
    if (
      !identity.runId
      || !identity.startedAt
      || !identity.endedAt
      || Number.isNaN(Date.parse(identity.startedAt))
      || Number.isNaN(Date.parse(identity.endedAt))
      || Date.parse(identity.endedAt) < Date.parse(identity.startedAt)
    ) {
      errors.push('run identity is missing IDs or has invalid timestamps');
    }
    if (
      !isObject(identity.runner)
      || typeof identity.runner.node !== 'string'
      || typeof identity.runner.platform !== 'string'
      || typeof identity.runner.architecture !== 'string'
      || typeof identity.runner.osRelease !== 'string'
      || typeof identity.runner.cpuModel !== 'string'
      || !Number.isInteger(identity.runner.logicalCpuCount)
      || identity.runner.logicalCpuCount <= 0
    ) {
      errors.push('run identity runner provenance is malformed');
    }
    const configuration = identity.configuration;
    if (
      !isObject(configuration)
      || !['enforce', 'warn', 'report'].includes(configuration.gatingMode)
      || !Number.isInteger(configuration.recallSamplesPerDay)
      || configuration.recallSamplesPerDay <= 0
      || !Number.isInteger(configuration.eventAppendSamplesPerDay)
      || configuration.eventAppendSamplesPerDay <= 0
      || !Number.isSafeInteger(configuration.wallClockBudgetMs)
      || configuration.wallClockBudgetMs <= 0
      || configuration.percentileMethod !== 'nearest-rank'
      || !Array.isArray(configuration.scheduledFaultIds)
      || configuration.scheduledFaultIds.some(
        id => typeof id !== 'string' || id.length === 0,
      )
      || new Set(configuration.scheduledFaultIds).size
        !== configuration.scheduledFaultIds.length
    ) {
      errors.push('run identity evidence configuration is malformed');
    }
    if (expectedMode === 'acceptance') {
      if (
        identity.authoritative !== true
        || identity.days !== 28
        || identity.activitiesPerDay !== 20
        || identity.learningEnabled !== true
      ) {
        errors.push('acceptance identity is not the authoritative 28x20 learning configuration');
      }
    } else if (identity.authoritative !== false) {
      errors.push('infrastructure and smoke evidence must be non-authoritative');
    }
    if (expectedMode === 'infrastructure' && (identity.days !== 28 || identity.activitiesPerDay !== 20 || identity.learningEnabled !== true)) {
      errors.push('infrastructure identity requires the full 28x20 learning configuration');
    }
  }

  if (!Array.isArray(report.criteria)) {
    errors.push('criteria array is missing');
  } else {
    const ids = report.criteria.map(criterion => criterion?.id);
    for (const id of CRITERION_IDS) {
      if (!ids.includes(id)) errors.push(`missing criterion: ${id}`);
    }
    if (new Set(ids).size !== ids.length) errors.push('criterion IDs are duplicated');
    if (ids.length !== CRITERION_IDS.length) errors.push('criterion count does not match registry');
    for (const criterion of report.criteria) validateCriterion(criterion, expectedMode, errors);
  }
  errors.push(...validatePersonaSoakNumericEvidence(report, expectedMode));

  const reconciliation = report.workloadReconciliation;
  const reconciliationCounts = [
    'attempted', 'accepted', 'completed', 'failed', 'duplicate', 'unresolved',
  ];
  const reconciliationLists = [
    'missingSourceIds',
    'duplicateSourceIds',
    'nonterminalSourceIds',
    'mailboxLinkMismatchSourceIds',
    'identityMismatchSourceIds',
  ];
  if (
    !isObject(reconciliation)
    || reconciliationCounts.some(
      key => !Number.isInteger(reconciliation[key]) || reconciliation[key] < 0,
    )
    || reconciliation.accepted > reconciliation.attempted
    || reconciliation.completed > reconciliation.attempted
    || reconciliationLists.some(
      key => !Array.isArray(reconciliation[key])
        || reconciliation[key].some(id => typeof id !== 'string' || id.length === 0),
    )
  ) {
    errors.push('workload reconciliation is missing or malformed');
  }
  if (!Array.isArray(report.metrics) || report.metrics.length !== identity?.days) {
    errors.push('daily metric count does not match the run identity');
  } else {
    for (const [index, metric] of report.metrics.entries()) {
      if (
        !isObject(metric)
        || metric.day !== index + 1
        || !Number.isInteger(metric.eventCount)
        || metric.eventCount <= 0
        || !Number.isInteger(metric.eventFirstSeq)
        || !Number.isInteger(metric.eventLastSeq)
        || metric.eventLastSeq < metric.eventFirstSeq
        || metric.eventSequenceContinuous !== true
        || metric.eventIdsUnique !== true
      ) {
        errors.push(`daily metric ${index + 1} has malformed event continuity evidence`);
      }
      const pruning = metric?.leaseHistoryPruning;
      if (
        !isObject(pruning)
        || !Number.isInteger(pruning.beforeCount)
        || pruning.beforeCount < 0
        || !Number.isInteger(pruning.afterCount)
        || pruning.afterCount < 0
        || pruning.afterCount > 50
        || !Number.isInteger(pruning.examined)
        || pruning.examined !== pruning.beforeCount
        || !Number.isInteger(pruning.deleted)
        || pruning.deleted < 0
        || pruning.afterCount !== pruning.beforeCount - pruning.deleted
        || !Number.isInteger(pruning.retainedProtected)
        || pruning.retainedProtected < 0
        || pruning.retainedUnverifiable !== 0
        || !Number.isInteger(pruning.observedAcquisitionCount)
        || pruning.observedAcquisitionCount < pruning.beforeCount
        || pruning.observedAcquisitionCount !== pruning.observedFencingTokenCount
        || !/^[0-9a-f]{64}$/.test(pruning.prePruneSnapshotSha256 ?? '')
      ) {
        errors.push(`daily metric ${index + 1} has malformed or unbounded lease-pruning evidence`);
      }
      if (index > 0) {
        const previous = report.metrics[index - 1];
        if (
          Number.isInteger(previous?.eventLastSeq)
          && Number.isInteger(metric?.eventFirstSeq)
          && (
            metric.eventFirstSeq > previous.eventLastSeq + 1
            || metric.eventLastSeq < previous.eventLastSeq
          )
        ) {
          errors.push(`daily metric ${index + 1} does not connect to the prior event range`);
        }
      }
    }
    const attempted = report.metrics.reduce(
      (total, metric) => total + (metric.activitiesAttempted ?? 0),
      0,
    );
    if (attempted !== reconciliation?.attempted) {
      errors.push('daily attempted count does not match workload reconciliation');
    }
  }
  const runtimeEvidence = report.runtimeEvidence;
  if (
    !isObject(runtimeEvidence)
    || !Number.isInteger(runtimeEvidence.persistedLeaseAcquisitions)
    || runtimeEvidence.persistedLeaseAcquisitions < 0
    || !Number.isInteger(runtimeEvidence.retainedLeaseRecords)
    || runtimeEvidence.retainedLeaseRecords < 0
    || runtimeEvidence.retainedLeaseRecords > 50
    || runtimeEvidence.persistedLeaseAcquisitions !== runtimeEvidence.observedFencingTokenCount
    || !/^[0-9a-f]{64}$/.test(runtimeEvidence.leaseAcquisitionProofSha256 ?? '')
  ) {
    errors.push('runtime lease-acquisition proof is missing, inconsistent, or unbounded');
  } else {
    const finalPruning = Array.isArray(report.metrics)
      ? report.metrics.at(-1)?.leaseHistoryPruning
      : undefined;
    if (
      runtimeEvidence.retainedLeaseRecords > runtimeEvidence.persistedLeaseAcquisitions
      || !isObject(finalPruning)
      || finalPruning.afterCount !== runtimeEvidence.retainedLeaseRecords
      || finalPruning.observedAcquisitionCount !== runtimeEvidence.persistedLeaseAcquisitions
      || finalPruning.observedFencingTokenCount !== runtimeEvidence.observedFencingTokenCount
    ) {
      errors.push('final runtime lease proof does not match the final daily pruning checkpoint');
    }
  }

  if (!Array.isArray(report.faultEvidence)) {
    errors.push('fault evidence array is missing');
  } else {
    const faultIds = new Set();
    for (const fault of report.faultEvidence) {
      if (!fault?.id || faultIds.has(fault.id)) errors.push(`invalid or duplicate fault ID: ${fault?.id}`);
      faultIds.add(fault?.id);
      if (!['passed', 'failed', 'not_evaluated'].includes(fault?.status)) {
        errors.push(`${fault?.id}: invalid fault status`);
      }
      if (
        !isObject(fault?.before)
        || !hasOnlyJsonValues(fault.before)
        || !isObject(fault?.fault)
        || !hasOnlyJsonValues(fault.fault)
        || !isObject(fault?.after)
        || !hasOnlyJsonValues(fault.after)
        || !Array.isArray(fault?.provenance)
        || fault.provenance.length === 0
        || fault.provenance.some(source => typeof source !== 'string' || source.length === 0)
      ) {
        errors.push(`${fault?.id}: malformed before/fault/after provenance`);
      }
      if (
        fault?.status === 'passed'
        && ('captureError' in fault.before || 'captureError' in fault.after)
      ) {
        errors.push(`${fault?.id}: passed fault contains a snapshot capture error`);
      }
      if (
        fault?.status !== 'passed'
        && (typeof fault?.failureReason !== 'string' || fault.failureReason.length === 0)
      ) {
        errors.push(`${fault?.id}: non-passing fault has no failure reason`);
      }
    }
  }

  const expectedFaultIds = identity?.configuration?.scheduledFaultIds ?? [];
  const actualFaultIds = report.faultEvidence?.map(fault => fault.id) ?? [];
  const missingFaultIds = expectedFaultIds.filter(id => !actualFaultIds.includes(id));
  const unexpectedFaultIds = actualFaultIds.filter(id => !expectedFaultIds.includes(id));
  if (missingFaultIds.length > 0 || unexpectedFaultIds.length > 0) {
    errors.push(
      `fault evidence does not match the scheduled matrix (missing=${missingFaultIds.join(',')}; unexpected=${unexpectedFaultIds.join(',')})`,
    );
  }

  const workloadCriterion = report.criteria?.find(
    criterion => criterion?.id === 'persisted-workload-reconciliation',
  );
  if (
    workloadCriterion?.status === 'passed'
    && (
      reconciliation?.accepted !== reconciliation?.attempted
      || reconciliation?.completed !== reconciliation?.attempted
      || reconciliation?.failed !== 0
      || reconciliation?.duplicate !== 0
      || reconciliation?.unresolved !== 0
      || reconciliationLists.some(key => reconciliation?.[key]?.length !== 0)
    )
  ) {
    errors.push('passed workload criterion conflicts with reconciliation evidence');
  }
  const faultCriterion = report.criteria?.find(
    criterion => criterion?.id === 'scheduled-fault-recovery',
  );
  if (
    faultCriterion?.status === 'passed'
    && report.faultEvidence?.some(fault => fault.status !== 'passed')
  ) {
    errors.push('passed fault criterion conflicts with non-passing fault evidence');
  }

  const jsonlLines = jsonlText.trimEnd().split('\n').filter(Boolean);
  const jsonl = [];
  for (const [index, line] of jsonlLines.entries()) {
    try {
      const record = JSON.parse(line);
      jsonl.push(record);
      if (line !== stableStringify(record)) {
        errors.push(`persona-soak.jsonl line ${index + 1} is not canonical JSON`);
      }
    } catch (error) {
      errors.push(`persona-soak.jsonl line ${index + 1} is malformed: ${error.message}`);
    }
  }
  const expectedJsonl = [
    {
      recordType: 'run',
      schemaVersion: report.schemaVersion,
      runIdentity: report.runIdentity,
    },
    ...(report.metrics ?? []).map(metric => ({ recordType: 'daily_metric', metric })),
    {
      recordType: 'workload_reconciliation',
      reconciliation: report.workloadReconciliation,
    },
    ...(report.faultEvidence ?? []).map(fault => ({ recordType: 'fault', fault })),
    ...(report.criteria ?? []).map(criterion => ({ recordType: 'criterion', criterion })),
  ];
  if (jsonl.length !== expectedJsonl.length) {
    errors.push('JSONL record count does not match the canonical JSON evidence');
  } else {
    for (const [index, expected] of expectedJsonl.entries()) {
      if (stableStringify(jsonl[index]) !== stableStringify(expected)) {
        errors.push(`persona-soak.jsonl record ${index + 1} differs from persona-soak.json`);
      }
    }
  }

  if (!markdown.includes(`Commit: ${expectedCommit}`)) {
    errors.push('Markdown report does not identify the exact commit');
  }
  if (identity?.runId && !markdown.includes(`Run ID: ${identity.runId}`)) {
    errors.push('Markdown report does not identify the run ID');
  }

  if (errors.length > 0) {
    throw new Error(`Persona soak artifact validation failed:\n- ${errors.join('\n- ')}`);
  }
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const values = parseArguments(process.argv.slice(2));
  const directory = path.resolve(values.get('directory') ?? 'soak-artifacts');
  const expectedCommit = values.get('commit')
    ?? process.env.FLUJO_SOAK_COMMIT
    ?? process.env.GITHUB_SHA;
  const expectedMode = values.get('mode') ?? 'acceptance';
  if (!expectedCommit) throw new Error('Expected commit is required.');
  if (!['smoke', 'infrastructure', 'acceptance'].includes(expectedMode)) throw new Error('Mode must be smoke, infrastructure or acceptance.');
  await validatePersonaSoakArtifacts({ directory, expectedCommit, expectedMode });
  process.stdout.write(`Validated Persona soak evidence for ${expectedCommit} (${expectedMode}).\n`);
}
