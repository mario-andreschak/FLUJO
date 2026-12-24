import type {
  FlowExecutionAuthority,
  PersonaActivityMutationContext,
} from '@/backend/execution/flow/types';
import type { Persona } from '@/shared/types/enduringAgent';
import { createLogger } from '@/utils/logger';

import {
  getPersona,
  getPersonaDeletionTombstone,
  updatePersonaRoleVersionWithinRuntimeLock,
  updatePersonaWithinRuntimeLock,
} from './store';
import { notePersonaSave } from './personaChangeNotes';
import { keepPersonaVersion } from './personaVersions';
import { withPersonaRuntimeLock, type PersonaRuntimeLock } from './runtimeLock';

const log = createLogger('backend/services/enduringAgents/domainMutation');

export class PersonaDomainNotFoundError extends Error {
  readonly code = 'PERSONA_DOMAIN_NOT_FOUND';

  constructor(readonly recordKind: string, readonly recordId: string) {
    super(`${recordKind} ${JSON.stringify(recordId)} was not found.`);
    this.name = 'PersonaDomainNotFoundError';
  }
}

export class PersonaDomainConflictError extends Error {
  constructor(
    message: string,
    readonly code = 'PERSONA_DOMAIN_CONFLICT',
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PersonaDomainConflictError';
  }
}

/** A Persona whose making was cut short is finished first. When that does not work now, a change of it still counts. */
async function finishedIfPossible(persona: Persona, lock: PersonaRuntimeLock): Promise<Persona> {
  if (persona.provisioningState !== 'pending') return persona;
  const { finishPersonaProvisioningWithinRuntimeLock } = await import('./factory');
  try {
    return await finishPersonaProvisioningWithinRuntimeLock(persona, lock);
  } catch (error) {
    log.warn(`Agent ${persona.id} could not be finished yet; the change is saved anyway.`, error);
    return await getPersona(persona.id) ?? persona;
  }
}

export async function finishPersonaProvisioning(personaId: string): Promise<Persona> {
  return withPersonaDomainMutation(personaId, {}, async ({ persona }) => persona);
}

export interface PersonaDomainMutationOptions {
  /** Present only inside a trusted Persona Flow/meeting execution. */
  executionAuthority?: FlowExecutionAuthority;
  /** The task itself makes everything a Persona needs whose making was cut short. */
  makesPersona?: boolean;
  /** Administrative capability for one exact future-Activity Role selection. */
  nextRoleVersionId?: string;
}

/**
 * Serialize a Persona-owned change with everything else that writes this Persona. What a person changes is saved
 * at once, also while the Persona works: an Activity runs on the copies it froze when it started, so only the next
 * one uses the change. A Flow changes something only with the authority of its live Activity.
 */
export async function withPersonaDomainMutation<T>(
  personaId: string,
  options: PersonaDomainMutationOptions,
  task: (context: PersonaActivityMutationContext) => Promise<T>,
): Promise<T> {
  if (options.executionAuthority) {
    if (options.nextRoleVersionId !== undefined) {
      throw new PersonaDomainConflictError(
        'Only a person can give a Persona another Role.',
      );
    }
    const commit = options.executionAuthority.commitPersonaMutation;
    if (!commit) {
      throw new PersonaDomainConflictError(
        'Persona domain mutation requires lock-capable Activity authority.',
      );
    }
    return commit(async (context) => {
      if (context.persona.id !== personaId || context.activity?.personaId !== personaId) {
        throw new PersonaDomainConflictError('Persona mutation authority crossed actor ownership.');
      }
      return task(context);
    });
  }

  return withPersonaRuntimeLock(personaId, async (lock) => {
    const stored = await getPersona(personaId);
    if (!stored || await getPersonaDeletionTombstone(personaId)) {
      throw new PersonaDomainNotFoundError('Persona', personaId);
    }
    const persona = options.makesPersona ? stored : await finishedIfPossible(stored, lock);
    return task({
      persona,
      updatePersona: async (next) => {
        if (persona.provisioningState !== 'pending') await keepPersonaVersion(persona, next);
        const saved = await (options.nextRoleVersionId === undefined
          ? updatePersonaWithinRuntimeLock(next, lock)
          : updatePersonaRoleVersionWithinRuntimeLock(next, {
              expectedCurrentRoleVersionId: persona.roleVersionId,
              nextRoleVersionId: options.nextRoleVersionId,
            }, lock));
        await notePersonaSave(persona.provisioningState === 'pending' ? null : persona, saved);
        return saved;
      },
    });
  });
}
