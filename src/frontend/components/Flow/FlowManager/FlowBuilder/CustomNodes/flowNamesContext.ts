import { createContext } from 'react';

/** Human-readable flow names available to nodes rendered in the FlowBuilder. */
export const FlowNamesContext = createContext<ReadonlyMap<string, string>>(new Map());

/** What the app list calls each app (tool server), by the name the agents use for it. */
export const ShownServerNamesContext = createContext<ReadonlyMap<string, string>>(new Map());
