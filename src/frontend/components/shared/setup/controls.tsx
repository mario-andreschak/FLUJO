'use client';

import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

/** Which saved fields have a control in the window right now. What has none is shown under "Everything else", so nothing that is saved stays unseen. */
export interface Controls {
  add: (names: readonly string[]) => () => void;
  subscribe: (onChange: () => void) => () => void;
  shown: () => ReadonlySet<string>;
}

const NOTHING: ReadonlySet<string> = new Set();

export function createControls(): Controls {
  let groups: readonly (readonly string[])[] = [];
  let shown = NOTHING;
  const listeners = new Set<() => void>();
  const change = (next: typeof groups) => {
    groups = next;
    shown = new Set(groups.flat());
    listeners.forEach(tell => tell());
  };
  return {
    add: names => {
      const group = [...names];
      change([...groups, group]);
      return () => change(groups.filter(item => item !== group));
    },
    subscribe: onChange => {
      listeners.add(onChange);
      return () => { listeners.delete(onChange); };
    },
    shown: () => shown,
  };
}

const ControlsContext = createContext<Controls | null>(null);

export function WithControls({ children }: { children: ReactNode }) {
  const [controls] = useState(createControls);
  return <ControlsContext value={controls}>{children}</ControlsContext>;
}

/** Says that a form shows a control for these saved fields. A field inside another one is written `outer.inner`. Outside a setup window nobody listens. */
export function useHasControl(...names: (string | false | undefined)[]) {
  const controls = useContext(ControlsContext);
  const key = names.filter(Boolean).join('\n');
  useLayoutEffect(() => key ? controls?.add(key.split('\n')) : undefined, [controls, key]);
}

/** Whether a form stands in a setup window, where there is room for all of it. */
export const useIsInSetup = () => useContext(ControlsContext) !== null;

const never = () => () => undefined;
const nothing = () => NOTHING;

export function useShownControls(): ReadonlySet<string> {
  const controls = useContext(ControlsContext);
  return useSyncExternalStore(controls?.subscribe ?? never, controls?.shown ?? nothing, nothing);
}
