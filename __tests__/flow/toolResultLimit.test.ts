/**
 * Tool result size limit (issues #1226 and #1491): the one rule every tool-result path
 * uses to decide what moves to a run resource, plus the checks the Settings
 * page and its API apply to what a person types.
 */
import {
  autoToolResultBytes,
  kilobytesToToolResultBytes,
  normalizeRunResourceSettings,
  normalizeStepToolResultLimit,
  resolveToolResultBound,
  sameToolResultLimitChoice,
  toolResultBytesToKilobytes,
  toolResultLimitChoice,
  toolResultLimitChoicePatch,
  toolResultLimitChoices,
  toolResultLimitSettings,
  toolResultLimitUpdate,
  toolResultSafetyBytes,
  validateToolResultLimitPatch,
} from '@/shared/toolResultLimit';
import { DEFAULT_RUN_RESOURCE_SETTINGS, type RunResourceSettings } from '@/shared/types/runResources';

const offSettings: RunResourceSettings = { ...DEFAULT_RUN_RESOURCE_SETTINGS, toolResultTruncationEnabled: false };

const on = (extra: Partial<RunResourceSettings> = {}): RunResourceSettings => ({
  ...DEFAULT_RUN_RESOURCE_SETTINGS, toolResultTruncationEnabled: true, ...extra,
});

describe('resolveToolResultBound', () => {
  it('is off by default (#1491): results reach the model whole, only the safety ceiling stays', () => {
    expect(DEFAULT_RUN_RESOURCE_SETTINGS.toolResultTruncationEnabled).toBe(false);
    expect(resolveToolResultBound(DEFAULT_RUN_RESOURCE_SETTINGS, 200_000)).toEqual({
      maxBytes: 400_000, maxLines: 0, reason: 'safety', safetyBytes: 400_000, contextWindow: 200_000, contextWindowKnown: true,
    });
    expect(resolveToolResultBound(undefined, 200_000)).toMatchObject({ maxBytes: 400_000, maxLines: 0, reason: 'safety' });
    expect(resolveToolResultBound({}, 200_000)).toMatchObject({ maxBytes: 400_000, maxLines: 0, reason: 'safety' });
    // A 200 KB bash output fits a 200,000-token model whole.
    expect(200 * 1024).toBeLessThan(resolveToolResultBound(DEFAULT_RUN_RESOURCE_SETTINGS, 200_000).maxBytes);
  });

  it('keeps a last-resort guard for a result larger than the whole context window', () => {
    // 1 MB against a 128K-token model (about 512 KB): moved, not sent.
    const bound = resolveToolResultBound(DEFAULT_RUN_RESOURCE_SETTINGS, 128_000);
    expect(bound).toMatchObject({ reason: 'safety', maxBytes: 256_000 });
    expect(1024 * 1024).toBeGreaterThan(bound.maxBytes);
  });

  it('switched off, only applies the safety ceiling (half the window, no line limit)', () => {
    expect(resolveToolResultBound(offSettings, 200_000)).toEqual({
      maxBytes: 400_000, maxLines: 0, reason: 'safety', safetyBytes: 400_000, contextWindow: 200_000, contextWindowKnown: true,
    });
    expect(resolveToolResultBound({ toolResultTruncationEnabled: false }, 200_000)).toMatchObject({ reason: 'safety' });
  });

  it('assumes a 128K-token window when the model does not state one', () => {
    for (const window of [undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(resolveToolResultBound(offSettings, window))
        .toMatchObject({ maxBytes: 256 * 1024, contextWindow: 131_072, contextWindowKnown: false });
      expect(resolveToolResultBound(on(), window))
        .toMatchObject({ maxBytes: 16 * 1024, contextWindow: 131_072, contextWindowKnown: false });
    }
  });

  it('automatic: a fiftieth of the window, from 16 KiB to 64 KiB, scaling with the model', () => {
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'auto' }), 200_000))
      .toMatchObject({ maxBytes: 16 * 1024, maxLines: 0, reason: 'limit' });
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'auto' }), 500_000).maxBytes).toBe(40_000);
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'auto' }), 1_000_000).maxBytes).toBe(64 * 1024);
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'auto' })).maxBytes).toBe(16 * 1024);
    // A 32K window would give 2,560 bytes; the floor keeps results useful.
    expect(autoToolResultBytes(32_000)).toBe(16 * 1024);
  });

  it('automatic never exceeds the safety ceiling on a tiny window', () => {
    // 4,000 tokens: safety is 8,000 bytes, below the 16 KiB floor.
    expect(toolResultSafetyBytes(4_000)).toBe(8_000);
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'auto' }), 4_000)).toMatchObject({ maxBytes: 8_000, reason: 'limit' });
    expect(toolResultSafetyBytes(1)).toBe(4 * 1024);
  });

  it('custom: uses the bytes and lines the person chose', () => {
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'custom', toolResultMaxBytes: 50 * 1024, toolResultMaxLines: 300 }), 200_000))
      .toMatchObject({ maxBytes: 50 * 1024, maxLines: 300, reason: 'limit' });
  });

  it('custom: a limit larger than the model can take falls back to the safety ceiling', () => {
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'custom', toolResultMaxBytes: 10 * 1024 * 1024 }), 200_000))
      .toMatchObject({ maxBytes: 400_000, reason: 'safety' });
    // 0 switches the byte limit off; the ceiling stays.
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'custom', toolResultMaxBytes: 0 }), 200_000))
      .toMatchObject({ maxBytes: 400_000, reason: 'safety' });
  });

  it('treats settings written before #1226 (no mode, bytes set) as custom', () => {
    expect(resolveToolResultBound({ toolResultTruncationEnabled: true, toolResultMaxBytes: 50_000 }, 200_000))
      .toMatchObject({ maxBytes: 50_000, reason: 'limit' });
    expect(resolveToolResultBound({ toolResultTruncationEnabled: true }, 200_000).maxBytes).toBe(16 * 1024);
  });
});

describe('validateToolResultLimitPatch', () => {
  it('accepts a full valid change', () => {
    const body = { toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 2048, toolResultMaxLines: 0 };
    expect(validateToolResultLimitPatch(body)).toEqual({ ok: true, patch: body });
    expect(validateToolResultLimitPatch({})).toEqual({ ok: true, patch: {} });
  });

  it.each([
    [null, 'invalid-body', undefined],
    [[], 'invalid-body', undefined],
    [{ textThresholdChars: 1 }, 'unknown-field', 'textThresholdChars'],
    [{ toolResultTruncationEnabled: 'yes' }, 'invalid-enabled', 'toolResultTruncationEnabled'],
    [{ toolResultLimitMode: 'smart' }, 'invalid-mode', 'toolResultLimitMode'],
    [{ toolResultMaxBytes: 1023 }, 'invalid-size', 'toolResultMaxBytes'],
    [{ toolResultMaxBytes: 100 * 1024 * 1024 + 1 }, 'invalid-size', 'toolResultMaxBytes'],
    [{ toolResultMaxBytes: 2048.5 }, 'invalid-size', 'toolResultMaxBytes'],
    [{ toolResultMaxBytes: '2048' }, 'invalid-size', 'toolResultMaxBytes'],
    [{ toolResultMaxLines: -1 }, 'invalid-lines', 'toolResultMaxLines'],
    [{ toolResultMaxLines: 10_000_001 }, 'invalid-lines', 'toolResultMaxLines'],
  ])('refuses %j', (body, error, field) => {
    expect(validateToolResultLimitPatch(body)).toEqual({ ok: false, error, ...(field ? { field } : {}) });
  });
});

describe('units shown on the Settings page', () => {
  it('turns whole kilobytes into bytes and refuses anything else', () => {
    expect(kilobytesToToolResultBytes('1')).toBe(1024);
    expect(kilobytesToToolResultBytes(' 256 ')).toBe(256 * 1024);
    expect(kilobytesToToolResultBytes('102400')).toBe(100 * 1024 * 1024);
    for (const text of ['0', '102401', '1.5', '-3', '', 'abc', '1e3']) {
      expect(kilobytesToToolResultBytes(text)).toBeNull();
    }
  });

  it('shows bytes as whole kilobytes, never rounding a real limit down to 0', () => {
    expect(toolResultBytesToKilobytes(256 * 1024)).toBe(256);
    expect(toolResultBytesToKilobytes(100_000)).toBe(98);
    expect(toolResultBytesToKilobytes(1)).toBe(1);
  });
});

describe('normalizeRunResourceSettings', () => {
  it('fills defaults for a missing or broken file', () => {
    expect(normalizeRunResourceSettings(undefined)).toEqual(DEFAULT_RUN_RESOURCE_SETTINGS);
    expect(normalizeRunResourceSettings('broken')).toEqual(DEFAULT_RUN_RESOURCE_SETTINGS);
  });

  it('keeps a hand-set byte limit from before #1226 as a custom limit', () => {
    const settings = normalizeRunResourceSettings({ toolResultTruncationEnabled: true, toolResultMaxBytes: 50_000 });
    expect(settings).toMatchObject({ toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 50_000 });
  });

  it('replaces broken values instead of failing tool calls', () => {
    const settings = normalizeRunResourceSettings({
      toolResultTruncationEnabled: 'true', toolResultMaxBytes: 'big', toolResultMaxLines: -4, autoCaptureEnabled: false,
    });
    expect(settings).toMatchObject({
      toolResultTruncationEnabled: false, toolResultLimitMode: 'auto',
      toolResultMaxBytes: DEFAULT_RUN_RESOURCE_SETTINGS.toolResultMaxBytes,
      toolResultMaxLines: DEFAULT_RUN_RESOURCE_SETTINGS.toolResultMaxLines,
      autoCaptureEnabled: false,
    });
  });

  it('has no line limit unless somebody saved one; the 10,000 every file had until 3.51 was no choice', () => {
    expect(normalizeRunResourceSettings({}).toolResultMaxLines).toBe(0);
    expect(normalizeRunResourceSettings({ toolResultMaxLines: 10_000 }).toolResultMaxLines).toBe(0);
    expect(normalizeRunResourceSettings({ toolResultMaxLines: 500 }).toolResultMaxLines).toBe(500);
  });

  it('keeps an explicit switch and falls back to off for a missing or broken one', () => {
    expect(normalizeRunResourceSettings({ toolResultTruncationEnabled: false }).toolResultTruncationEnabled).toBe(false);
    expect(normalizeRunResourceSettings({ toolResultTruncationEnabled: true }).toolResultTruncationEnabled).toBe(true);
    expect(normalizeRunResourceSettings({}).toolResultTruncationEnabled).toBe(false);
    expect(normalizeRunResourceSettings({ toolResultTruncationEnabled: 1 }).toolResultTruncationEnabled).toBe(false);
  });

  it('moves a workspace on the old automatic default to off (#1491)', () => {
    // What #1500 saved after someone changed only the line limit: the mode, never the switch.
    expect(normalizeRunResourceSettings({ toolResultLimitMode: 'auto', toolResultMaxLines: 500 }))
      .toMatchObject({ toolResultTruncationEnabled: false, toolResultMaxLines: 500 });
    // A file written before #1226 with a hand-set size was off until #1500 made the limit default on.
    expect(normalizeRunResourceSettings({ toolResultMaxBytes: 50_000 }))
      .toMatchObject({ toolResultTruncationEnabled: false, toolResultLimitMode: 'custom', toolResultMaxBytes: 50_000 });
  });

  it('keeps a limit someone chose on purpose (#1491)', () => {
    // Switched on by hand, with the automatic size.
    expect(normalizeRunResourceSettings({ toolResultTruncationEnabled: true, toolResultLimitMode: 'auto' }))
      .toMatchObject({ toolResultTruncationEnabled: true, toolResultLimitMode: 'auto' });
    // A custom size picked while #1500 had the limit on by default: saved without the switch.
    expect(normalizeRunResourceSettings({ toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 }))
      .toMatchObject({ toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 });
    // "Custom size" chosen then, with the size field left at its default: only the mode was saved.
    expect(normalizeRunResourceSettings({ toolResultLimitMode: 'custom' }))
      .toMatchObject({ toolResultTruncationEnabled: true, toolResultMaxBytes: 256 * 1024 });
    // The tool boundary reads raw settings the same way.
    expect(resolveToolResultBound({ toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 }, 200_000))
      .toMatchObject({ maxBytes: 32 * 1024, reason: 'limit' });
    expect(resolveToolResultBound({ toolResultLimitMode: 'auto' }, 200_000)).toMatchObject({ reason: 'safety' });
    // Switched off by hand stays off whatever size is saved.
    expect(normalizeRunResourceSettings({ toolResultTruncationEnabled: false, toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 }))
      .toMatchObject({ toolResultTruncationEnabled: false });
  });

  it('writes the switch and the mode out on every save, so a later default cannot flip them', () => {
    expect(toolResultLimitUpdate({ textThresholdChars: 4096 }, { toolResultMaxLines: 9 })).toEqual({
      textThresholdChars: 4096, toolResultTruncationEnabled: false, toolResultLimitMode: 'auto', toolResultMaxLines: 9,
    });
    expect(toolResultLimitUpdate({ toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 }, { toolResultMaxLines: 9 }))
      .toMatchObject({ toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 });
  });

  it('gives the Settings page exactly its four fields', () => {
    expect(toolResultLimitSettings({ toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 4096 })).toEqual({
      toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 4096, toolResultMaxLines: 0,
    });
  });
});

describe('the limit an AI step sets for itself', () => {
  it('wins over the workspace setting in both directions and keeps the workspace line limit', () => {
    expect(resolveToolResultBound(DEFAULT_RUN_RESOURCE_SETTINGS, 200_000, { mode: 'custom', maxBytes: 2048 }))
      .toMatchObject({ maxBytes: 2048, maxLines: 0, reason: 'limit' });
    expect(resolveToolResultBound(offSettings, 1_000_000, { mode: 'auto' }))
      .toMatchObject({ maxBytes: 64 * 1024, maxLines: 0, reason: 'limit' });
    expect(resolveToolResultBound(on({ toolResultMaxLines: 50 }), 200_000, { mode: 'auto' }))
      .toMatchObject({ maxBytes: 16 * 1024, maxLines: 50, reason: 'limit' });
    expect(resolveToolResultBound(on({ toolResultLimitMode: 'custom', toolResultMaxBytes: 1024 }), 200_000, { mode: 'off' }))
      .toMatchObject({ maxBytes: 400_000, maxLines: 0, reason: 'safety' });
  });

  it('never lifts the safety ceiling', () => {
    expect(resolveToolResultBound(DEFAULT_RUN_RESOURCE_SETTINGS, 8_000, { mode: 'custom', maxBytes: 100 * 1024 * 1024 }))
      .toMatchObject({ maxBytes: 16_000, reason: 'safety' });
  });

  it('reads only what the editor can save; anything else means "use the workspace setting"', () => {
    expect(normalizeStepToolResultLimit({ mode: 'off' })).toEqual({ mode: 'off' });
    expect(normalizeStepToolResultLimit({ mode: 'custom', maxBytes: 65_536 })).toEqual({ mode: 'custom', maxBytes: 65_536 });
    for (const broken of [undefined, null, 'auto', [], { mode: 'custom' }, { mode: 'custom', maxBytes: 0 }, { mode: 'huge' }]) {
      expect(normalizeStepToolResultLimit(broken)).toBeUndefined();
    }
    expect(resolveToolResultBound(on(), 200_000, { mode: 'custom', maxBytes: -5 } as never)).toMatchObject({ maxBytes: 16 * 1024 });
  });
});

describe('the step limit in an agent description (FlowSpec)', () => {
  const { compileFlowSpec, flowToSpec } = jest.requireActual('@/utils/shared/flowSpecCompiler') as typeof import('@/utils/shared/flowSpecCompiler');
  const example = jest.requireActual('../../docs/examples/code-mode-folder-report.flowspec.json') as import('@/utils/shared/flowSpecCompiler').FlowSpec;
  const context = { models: [{ id: 'model', name: '<your model>' }], servers: [{ name: 'filesystem' }] };
  const withLimit = (toolResultLimit: unknown) => compileFlowSpec({
    ...example,
    nodes: example.nodes.map((node) => node.type === 'process' ? { ...node, toolResultLimit: toolResultLimit as never } : node),
  }, context);
  const stepOf = (compiled: ReturnType<typeof compileFlowSpec>) => compiled.flow!.nodes.find((node) => node.type === 'process')!;

  it.each([
    [64, { mode: 'custom', maxBytes: 64 * 1024 }],
    ['auto', { mode: 'auto' }],
    ['off', { mode: 'off' }],
  ])('stores %p on the step and gives it back the same way', (written, stored) => {
    const compiled = withLimit(written);
    expect(stepOf(compiled).data.properties?.toolResultLimit).toEqual(stored);
    expect(flowToSpec(compiled.flow!).nodes.find((node) => node.type === 'process')?.toolResultLimit).toEqual(written);
  });

  it('warns and keeps the workspace setting for anything else', () => {
    for (const broken of [0, 2.5, 200_000, 'big']) {
      const compiled = withLimit(broken);
      expect(stepOf(compiled).data.properties?.toolResultLimit).toBeUndefined();
      expect(compiled.issues.map((issue) => issue.code)).toContain('invalid-tool-result-limit');
    }
  });
});

describe('the Settings slider', () => {
  const values = (extra: Partial<ReturnType<typeof toolResultLimitSettings>> = {}) => ({
    toolResultTruncationEnabled: true, toolResultLimitMode: 'custom' as const,
    toolResultMaxBytes: 256 * 1024, toolResultMaxLines: 0, ...extra,
  });
  const labels = (choices: ReturnType<typeof toolResultLimitChoices>) => choices
    .map((choice) => (choice.kind === 'size' ? choice.bytes / 1024 : choice.kind));

  it('goes from off over automatic to 1 MB', () => {
    expect(labels(toolResultLimitChoices({ kind: 'off' }))).toEqual(['off', 'auto', 32, 64, 128, 256, 512, 1024]);
  });

  it('shows the saved settings on the right stop', () => {
    expect(toolResultLimitChoice(values({ toolResultTruncationEnabled: false }))).toEqual({ kind: 'off' });
    expect(toolResultLimitChoice(values({ toolResultLimitMode: 'auto' }))).toEqual({ kind: 'auto' });
    expect(toolResultLimitChoice(values())).toEqual({ kind: 'size', bytes: 256 * 1024 });
  });

  it('gives a saved size that is no stop a stop of its own, in order', () => {
    expect(labels(toolResultLimitChoices({ kind: 'size', bytes: 50 * 1024 }))).toEqual(['off', 'auto', 32, 50, 64, 128, 256, 512, 1024]);
    expect(labels(toolResultLimitChoices({ kind: 'size', bytes: 4 * 1024 * 1024 })).at(-1)).toBe(4096);
    expect(labels(toolResultLimitChoices({ kind: 'size', bytes: 64 * 1024 }))).toHaveLength(8);
  });

  it('turns a stop into the change the API accepts', () => {
    for (const choice of toolResultLimitChoices({ kind: 'off' })) {
      expect(validateToolResultLimitPatch(toolResultLimitChoicePatch(choice)).ok).toBe(true);
    }
    expect(toolResultLimitChoicePatch({ kind: 'off' })).toEqual({ toolResultTruncationEnabled: false });
    expect(toolResultLimitChoicePatch({ kind: 'auto' })).toEqual({ toolResultTruncationEnabled: true, toolResultLimitMode: 'auto' });
    expect(toolResultLimitChoicePatch({ kind: 'size', bytes: 1024 * 1024 }))
      .toEqual({ toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 1024 * 1024 });
  });

  it('compares stops by kind and size', () => {
    expect(sameToolResultLimitChoice({ kind: 'size', bytes: 1 }, { kind: 'size', bytes: 1 })).toBe(true);
    expect(sameToolResultLimitChoice({ kind: 'size', bytes: 1 }, { kind: 'size', bytes: 2 })).toBe(false);
    expect(sameToolResultLimitChoice({ kind: 'off' }, { kind: 'auto' })).toBe(false);
    expect(sameToolResultLimitChoice({ kind: 'auto' }, { kind: 'auto' })).toBe(true);
  });
});
