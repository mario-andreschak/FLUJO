import {
  FLEET_CREATION_STEPS, type FleetCreationStep, type FleetEvent, type FleetMachineCreationView, type FleetMachineSize, type FleetProblem, type FleetSizePreset,
} from '@/shared/types/fleet';
import type { TranslationKey } from '@/frontend/i18n/messages';

export const STEP_LABELS: Record<FleetCreationStep, TranslationKey> = {
  prepare: 'fleet.cloud.step.prepare',
  create: 'fleet.cloud.step.create',
  boot: 'fleet.cloud.step.boot',
  link: 'fleet.cloud.step.link',
  copy: 'fleet.cloud.step.copy',
  done: 'fleet.cloud.step.done',
};

/** What happens during each step, in plain words (the server's own words stay behind "Show details"). */
export const STEP_HELP: Record<FleetCreationStep, TranslationKey> = {
  prepare: 'fleet.cloud.stepHelp.prepare',
  create: 'fleet.cloud.stepHelp.create',
  boot: 'fleet.cloud.stepHelp.boot',
  link: 'fleet.cloud.stepHelp.link',
  copy: 'fleet.cloud.stepHelp.copy',
  done: 'fleet.cloud.stepHelp.done',
};

/** A size to pick: the provider's own preset, or one of the fallbacks (without a type name or cost) when its list could not be read. */
export type SizeChoice = Pick<FleetSizePreset, 'id' | 'size'> & Partial<Pick<FleetSizePreset, 'providerType' | 'cost'>>;

export type StepStatus = 'waiting' | 'running' | 'done' | 'failed';

export interface CreationProgress {
  /** The step FLUJO is on (or stopped at). */
  step: FleetCreationStep | null;
  /** The latest words FLUJO said about it. */
  text?: string;
  failed: boolean;
  done: boolean;
  machineId?: string;
  problem?: FleetProblem;
}

export const NO_PROGRESS: CreationProgress = { step: null, failed: false, done: false };

/** Folds one live event into a creation's progress (other creations' events and other kinds are ignored). */
export function applyStepEvent(progress: CreationProgress, event: FleetEvent, creationId: string): CreationProgress {
  if (event.kind !== 'machine.step' || event.creationId !== creationId) return progress;
  const step = event.step && FLEET_CREATION_STEPS.includes(event.step) ? event.step : progress.step;
  const failed = Boolean(event.problem);
  return {
    step,
    text: event.text || progress.text,
    failed,
    done: !failed && step === 'done',
    machineId: event.machineId ?? progress.machineId,
    ...(event.problem ? { problem: event.problem } : {}),
  };
}

/** The progress `GET /api/fleet/machines` reports, which wins over events when it is further along. */
export function applyCreationView(progress: CreationProgress, view: FleetMachineCreationView | undefined): CreationProgress {
  if (!view) return progress;
  const failed = view.state === 'failed' || view.state === 'cleaning-up' || view.state === 'cleaned-up';
  const done = view.state === 'done';
  const viewIndex = FLEET_CREATION_STEPS.indexOf(view.step);
  const ownIndex = progress.step ? FLEET_CREATION_STEPS.indexOf(progress.step) : -1;
  return {
    step: viewIndex >= ownIndex ? view.step : progress.step,
    text: progress.text,
    failed: failed || progress.failed,
    done: done || progress.done,
    machineId: view.machineId ?? progress.machineId,
    ...(view.problem ?? progress.problem ? { problem: view.problem ?? progress.problem } : {}),
  };
}

/** Each step's status for the checklist: done before the current one, running or failed on it, waiting after. */
export function stepStatuses(progress: CreationProgress): Record<FleetCreationStep, StepStatus> {
  const current = progress.step ? FLEET_CREATION_STEPS.indexOf(progress.step) : -1;
  return Object.fromEntries(FLEET_CREATION_STEPS.map((step, index) => {
    if (progress.done) return [step, 'done'];
    if (index < current) return [step, 'done'];
    if (index === current) return [step, progress.failed ? 'failed' : 'running'];
    return [step, 'waiting'];
  })) as Record<FleetCreationStep, StepStatus>;
}

/** Sizes to pick from when the provider's own list could not be read (no cost hints then). */
export const FALLBACK_SIZES: SizeChoice[] = [
  { id: 'small', size: { cpus: 2, memoryGb: 4, diskGb: 20 } },
  { id: 'medium', size: { cpus: 4, memoryGb: 8, diskGb: 40 } },
  { id: 'large', size: { cpus: 8, memoryGb: 16, diskGb: 80 } },
];

export function defaultSize(sizes: readonly SizeChoice[]): FleetMachineSize | null {
  return (sizes.find((preset) => preset.id === 'medium') ?? sizes[0])?.size ?? null;
}

export const sameSize = (a: FleetMachineSize, b: FleetMachineSize) =>
  a.cpus === b.cpus && a.memoryGb === b.memoryGb && a.diskGb === b.diskGb && (a.gpu ?? '') === (b.gpu ?? '');
