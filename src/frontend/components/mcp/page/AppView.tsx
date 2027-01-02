'use client';

import { PageView } from '@/frontend/appViews/PageView';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';

/** A view of an app, live. Its menu takes it elsewhere, where it goes on. On a phone it opens over the whole screen, when asked. */
export default function AppView(app: { serverName: string; name?: string; uri: string }) {
  return <PageView {...app} opens={!useIsSmallWindow()} />;
}
