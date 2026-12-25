import { createContext } from 'react';

/** The names of agents, for the helpers in a picture of steps. */
export const FlowNamesContext = createContext<ReadonlyMap<string, string>>(new Map());
