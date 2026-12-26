import { modelService } from '@/backend/services/model';
import { asFleetModel, fleetMachineOf, isFleetModel } from '@/shared/fleetModels';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { FleetOffers } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/fleet/paymentsThere');

/** Keeps with the AIs of a machine that are used here who pays for them there, so it is known while that machine is off. Never throws. */
export async function rememberPaymentsOf(machineId: string, { models: offered }: Pick<FleetOffers, 'models'>): Promise<void> {
  try {
    for (const model of (await modelService.loadModels()).filter(isFleetModel).map(asFleetModel)) {
      if (fleetMachineOf(model) !== machineId || model.fleet?.kind !== 'model') continue;
      const offer = offered.find(({ callAs }) => callAs === model.fleet!.callAs);
      if (!offer || offer.payment === model.fleet.payment) continue;
      const saved = await modelService.updateModel({ ...model, fleet: { ...model.fleet, payment: offer.payment }, ApiKey: MASKED_API_KEY });
      if (!saved.success) log.warn('Who pays for an AI of another machine could not be saved', { error: saved.error });
    }
  } catch (error) {
    log.warn('Who pays for the AIs of another machine could not be saved', { machineId, error });
  }
}
