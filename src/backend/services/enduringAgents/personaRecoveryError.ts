/** A recovery validation/conflict message that is safe to show to the owner. */
export class PersonaRecoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PersonaRecoveryError';
  }
}

/** An agent is at work. The backup can be made when it has finished. */
export class PersonaRecoveryBusyError extends PersonaRecoveryError {}

/** Something changed after the backup looked at it. A new look helps. */
export class PersonaRecoveryChangedError extends PersonaRecoveryError {}

/** The new workspace cannot have this name. */
export class PersonaRecoveryDestinationError extends PersonaRecoveryError {}

/** A newer FLUJO made the file. */
export class PersonaRecoveryNewerError extends PersonaRecoveryError {}
