/**
 * Capacity numbers grow with the machine and follow Settings (#1706).
 */
import os from 'node:os';
import {
  applyAgentCapacityPatch,
  automaticAgentCapacity,
  effectiveAgentCapacity,
  validateAgentCapacityPatch,
} from '@/shared/agentCapacity';
import { agentCapacityNow, setAgentCapacitySettings } from '@/backend/execution/flow/agentCapacityNow';
import { currentExecutionStreamLimits, ExecutionStreamAdmission } from '@/backend/execution/flow/engine/executionStream';
import { getFlowRunAdmissionDiagnostics } from '@/backend/execution/flow/runAdmission';

const GiB = 1024 ** 3;

afterEach(() => setAgentCapacitySettings({}));

describe('automatic numbers', () => {
  it('never fall below the old fixed numbers on a small machine', () => {
    expect(automaticAgentCapacity({ totalMemoryBytes: 4 * GiB, processors: 2 })).toEqual({
      maxRuns: 64, maxWorkspaceRuns: 32, maxWorkspaceStreams: 16, maxHelpers: 2, stallMinutes: 20,
    });
  });

  it('grow with memory and processors, as far as the machine goes', () => {
    expect(automaticAgentCapacity({ totalMemoryBytes: 32 * GiB, processors: 8 })).toEqual({
      maxRuns: 128, maxWorkspaceRuns: 64, maxWorkspaceStreams: 32, maxHelpers: 16, stallMinutes: 20,
    });
    expect(automaticAgentCapacity({ totalMemoryBytes: 16 * GiB, processors: 2 }).maxHelpers).toBe(4);
    expect(automaticAgentCapacity({ totalMemoryBytes: 1024 * GiB, processors: 128 })).toEqual({
      maxRuns: 4096, maxWorkspaceRuns: 2048, maxWorkspaceStreams: 1024, maxHelpers: 256, stallMinutes: 20,
    });
  });

  it('let any saved whole number win and ignore the rest', () => {
    const facts = { totalMemoryBytes: 32 * GiB, processors: 8 };
    expect(effectiveAgentCapacity({ maxHelpers: 3, maxWorkspaceStreams: 40 }, facts)).toMatchObject({ maxHelpers: 3, maxWorkspaceStreams: 40, maxProcessStreams: 160 });
    expect(effectiveAgentCapacity({ maxHelpers: 5_000, stallMinutes: 100_000 }, facts)).toMatchObject({ maxHelpers: 5_000, stallMinutes: 100_000 });
    expect(effectiveAgentCapacity({ maxHelpers: 0, maxRuns: 1.5 }, facts)).toMatchObject({ maxHelpers: 16, maxRuns: 128 });
  });
});

describe('patches from Settings', () => {
  it('accept whole numbers of any size and null for automatic', () => {
    expect(validateAgentCapacityPatch({ maxHelpers: 5_000, maxRuns: 1_000_000 })).toMatchObject({ ok: true });
    expect(validateAgentCapacityPatch({ maxHelpers: 8, stallMinutes: null })).toEqual({ ok: true, patch: { maxHelpers: 8, stallMinutes: null } });
    expect(applyAgentCapacityPatch({ maxHelpers: 2, stallMinutes: 5 }, { maxHelpers: 8, stallMinutes: null })).toEqual({ maxHelpers: 8 });
  });

  it('carry the workflow size guide, null going back to medium', () => {
    expect(validateAgentCapacityPatch({ workflowSize: 'large' })).toEqual({ ok: true, patch: { workflowSize: 'large' } });
    expect(validateAgentCapacityPatch({ workflowSize: 'huge' })).toMatchObject({ ok: false });
    expect(applyAgentCapacityPatch({ workflowSize: 'small', maxHelpers: 3 }, { workflowSize: null })).toEqual({ maxHelpers: 3 });
  });

  it('refuse unknown fields and numbers below 1 with the field name', () => {
    expect(validateAgentCapacityPatch({ maxHelpers: 0 })).toMatchObject({ ok: false, field: 'maxHelpers' });
    expect(validateAgentCapacityPatch({ maxHelpers: '4' })).toMatchObject({ ok: false, field: 'maxHelpers' });
    expect(validateAgentCapacityPatch({ fixedHeap: 1 })).toMatchObject({ ok: false });
    expect(validateAgentCapacityPatch([])).toMatchObject({ ok: false });
  });
});

describe('the live limits read the numbers on every check', () => {
  it('run admission follows Settings without a restart', () => {
    const automatic = automaticAgentCapacity({ totalMemoryBytes: os.totalmem(), processors: os.availableParallelism?.() ?? os.cpus().length });
    expect(getFlowRunAdmissionDiagnostics().maxProcessRuns).toBeGreaterThanOrEqual(64);
    expect(getFlowRunAdmissionDiagnostics().maxWorkspaceRuns).toBeLessThanOrEqual(automatic.maxWorkspaceRuns);
    setAgentCapacitySettings({ maxRuns: 7, maxWorkspaceRuns: 5 });
    expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ maxProcessRuns: 7, maxWorkspaceRuns: 5 });
  });

  it('live views follow Settings, and a full stream admission opens up when the number grows', () => {
    setAgentCapacitySettings({ maxWorkspaceStreams: 1 });
    expect(currentExecutionStreamLimits()).toMatchObject({ maxWorkspace: 1, maxProcess: 64 });
    const admission = new ExecutionStreamAdmission();
    const first = admission.reserve();
    expect(first).toBeDefined();
    expect(admission.reserve()).toBeUndefined();
    setAgentCapacitySettings({ maxWorkspaceStreams: 2 });
    const second = admission.reserve();
    expect(second).toBeDefined();
    first?.();
    second?.();
    expect(agentCapacityNow().maxWorkspaceStreams).toBe(2);
  });
});
