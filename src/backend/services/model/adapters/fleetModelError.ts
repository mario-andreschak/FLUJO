import type { FleetErrorText } from '@/shared/fleetModels';

/** A Fleet model that could not answer: `message` in English for programs, `text` for the person's language. */
export class FleetModelError extends Error {
  constructor(message: string, readonly text: FleetErrorText, readonly status?: number, readonly code = 'fleet_model_failed') {
    super(message);
    this.name = 'FleetModelError';
  }
}
