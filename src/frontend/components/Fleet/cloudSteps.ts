import type { FleetMachineSize, FleetProblem } from '@/shared/types/fleet';
import { CREATION_STEPS, type CreationStep, type CreationView, type SizePreset, type StepEvent } from './routeShapes';

export type StepStatus = 'waiting' | 'running' | 'done' | 'failed';

export interface CreationProgress {
  /** The step FLUJO is on (or stopped at). */
  step: CreationStep | null;
  /** The latest words FLUJO said about it. */
  text?: string;
  failed: boolean;
  done: boolean;
  machineId?: string;
  problem?: FleetProblem;
}

export const NO_PROGRESS: CreationProgress = { step: null, failed: false, done: false };

/** Folds one live event into a creation's progress (other creations' events and other kinds are ignored). */
export function applyStepEvent(progress: CreationProgress, event: StepEvent, creationId: string): CreationProgress {
  if (event.kind !== 'machine.step' || event.creationId !== creationId) return progress;
  const step = event.step && CREATION_STEPS.includes(event.step) ? event.step : progress.step;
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
export function applyCreationView(progress: CreationProgress, view: CreationView | undefined): CreationProgress {
  if (!view) return progress;
  const failed = view.state === 'failed' || view.state === 'cleaning-up' || view.state === 'cleaned-up';
  const done = view.state === 'done';
  const viewIndex = CREATION_STEPS.indexOf(view.step);
  const ownIndex = progress.step ? CREATION_STEPS.indexOf(progress.step) : -1;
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
export function stepStatuses(progress: CreationProgress): Record<CreationStep, StepStatus> {
  const current = progress.step ? CREATION_STEPS.indexOf(progress.step) : -1;
  return Object.fromEntries(CREATION_STEPS.map((step, index) => {
    if (progress.done) return [step, 'done'];
    if (index < current) return [step, 'done'];
    if (index === current) return [step, progress.failed ? 'failed' : 'running'];
    return [step, 'waiting'];
  })) as Record<CreationStep, StepStatus>;
}

/** Sizes to pick from when the provider's own list could not be read (no cost hints then). */
export const FALLBACK_SIZES: SizePreset[] = [
  { id: 'small', size: { cpus: 2, memoryGb: 4, diskGb: 20 } },
  { id: 'medium', size: { cpus: 4, memoryGb: 8, diskGb: 40 } },
  { id: 'large', size: { cpus: 8, memoryGb: 16, diskGb: 80 } },
];

export function defaultSize(sizes: readonly SizePreset[]): FleetMachineSize | null {
  return (sizes.find((preset) => preset.id === 'medium') ?? sizes[0])?.size ?? null;
}

export const sameSize = (a: FleetMachineSize, b: FleetMachineSize) =>
  a.cpus === b.cpus && a.memoryGb === b.memoryGb && a.diskGb === b.diskGb && (a.gpu ?? '') === (b.gpu ?? '');
