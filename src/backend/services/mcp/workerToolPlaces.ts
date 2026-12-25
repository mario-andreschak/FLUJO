import { waitingLine } from '@/utils/waitingLine';

/**
 * Tool calls of a FLUJO that works for another FLUJO which run at the same time, all runs together. The others wait for
 * their turn before their time limit starts, so a long line never turns into a failed call.
 */
export const workerToolPlaces = waitingLine('tool calls for another FLUJO');
