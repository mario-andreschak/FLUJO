import { limitedMachine, linkedMachineMark } from '@/backend/services/fleet/fleetCaller';
import { currentStarter } from './context';

/** For whom something is done: a person, and the linked machine that set it going. */
export interface WhoseWork {
  startedBy?: string;
  linkedMachine?: string;
}

export function whoseWorkNow(): WhoseWork {
  return { startedBy: currentStarter(), linkedMachine: linkedMachineMark() };
}

/** For whom a saved team or meeting works. */
export function whoseSavedWork(saved: { startedBy?: string; startedByMachine?: string; runsForMachine?: string }): WhoseWork {
  return { startedBy: saved.startedBy, linkedMachine: saved.startedByMachine ?? saved.runsForMachine };
}

/** Whether words need work of their own, because what is under way has the rights of somebody else. */
export function isForSomebodyElse(words: WhoseWork, underWay: WhoseWork): boolean {
  const machine = limitedMachine(words.linkedMachine);
  return words.startedBy !== underWay.startedBy || (machine !== undefined && machine !== underWay.linkedMachine);
}
