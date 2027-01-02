'use client';

import ServerLogo from '@/frontend/components/mcp/MCPServerManager/ServerLogo';
import { Face } from '@/frontend/components/ui';
import { pictureOfShippedApp } from '@/frontend/utils/shippedApps';
import { useKnownApps } from './KnownApps';
import { useAppName } from './useViewName';

/** The app of a view, with the picture, or the letter and the color, that it has on the page Apps. */
export function AppFace({ app, size }: { app: string; size: number }) {
  const config = useKnownApps()(app);
  const name = useAppName()({ serverName: app });
  return config
    ? <ServerLogo name={name} config={config} size={size} />
    : <Face name={name} picture={pictureOfShippedApp(app)} size={size} isThing />;
}
