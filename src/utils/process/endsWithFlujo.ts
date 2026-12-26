import { OWN_MARK } from '../../../bin/process-tree.mjs';

/** What a program needs in its environment to end with FLUJO, for those that do not get FLUJO's own (src/backend/ownPrograms.ts). */
export const endsWithFlujo = (): Record<string, string> => process.env[OWN_MARK] ? { [OWN_MARK]: process.env[OWN_MARK] } : {};
