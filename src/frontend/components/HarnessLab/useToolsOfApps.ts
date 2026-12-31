'use client';

import { useEffect, useRef, useState } from 'react';
import { mcpService } from '@/frontend/services/mcp';

/** What the apps an agent has with all their tools can do, as `app::tool`. */
export function useToolsOfApps(apps: readonly string[] | undefined): string[] {
  const [known, setKnown] = useState<Readonly<Record<string, string[]>>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const app of apps ?? []) {
      if (asked.current.has(app)) continue;
      asked.current.add(app);
      mcpService.listServerTools(app).then(
        ({ tools }) => setKnown(now => ({ ...now, [app]: tools.map(({ name }) => `${app}::${name}`) })),
        () => { asked.current.delete(app); },
      );
    }
  }, [apps]);
  return (apps ?? []).flatMap(app => known[app] ?? []);
}
