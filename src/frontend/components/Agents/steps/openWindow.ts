import { createContext, useContext } from 'react';

export const OpenWindow = createContext<((id: string) => void) | null>(null);

/** Opens everything about a step or a connection in a window of its own. Missing on a phone, where the settings have the whole page already. */
export const useStepWindow = () => useContext(OpenWindow);
