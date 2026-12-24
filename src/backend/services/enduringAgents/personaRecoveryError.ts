/** A recovery validation/conflict message that is safe to show to the owner. */
export class PersonaRecoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PersonaRecoveryError';
  }
}

/** Something changed after the backup looked at it. A new look helps. */
export class PersonaRecoveryChangedError extends PersonaRecoveryError {}

/** A newer FLUJO made the file. */
export class PersonaRecoveryNewerError extends PersonaRecoveryError {}
