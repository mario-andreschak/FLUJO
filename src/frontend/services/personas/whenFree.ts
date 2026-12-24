import { PersonasApiError } from './index';

const ASK_AGAIN_MS = 2_000;

const isWorking = (cause: unknown) => cause instanceof PersonasApiError && cause.code === 'PERSONA_DOMAIN_BUSY';

/**
 * Makes a change to an agent. Some changes have to wait until the agent has finished what it does right now;
 * then this waits and makes them, also when the person has left the page in the meantime.
 */
export async function whenFree<T>(change: () => Promise<T>, onWait: () => void): Promise<T> {
  for (;;) {
    try {
      return await change();
    } catch (cause) {
      if (!isWorking(cause)) throw cause;
      onWait();
      await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
    }
  }
}
