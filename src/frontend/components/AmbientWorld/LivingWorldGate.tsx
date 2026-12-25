"use client";

import { usePathname } from 'next/navigation';
import { useOpenedChatId } from '@/frontend/hooks/useOpenedChatId';
import { useTheme } from '@/frontend/contexts/ThemeContext';
import { lazyOptional } from '@/frontend/lazy';
import { isChatPage } from '@/frontend/utils/chatAddresses';
import { resolveRiverScene, RIVER_SCENES } from './sceneMap';

const RiverWorld = lazyOptional(() => import('./RiverWorld'), { name: 'RiverWorld' });

export default function LivingWorldGate() {
  const openedChat = useOpenedChatId();
  const pathname = usePathname();
  const isStart = isChatPage(pathname) && openedChat === undefined;
  const { landscapeMode, themeHydrated } = useTheme();
  const enabled = themeHydrated && (
    landscapeMode === 'everywhere'
    || (landscapeMode === 'start' && isStart)
  );

  if (!enabled) return null;
  return <RiverWorld scene={isStart ? RIVER_SCENES.home : resolveRiverScene(pathname)} />;
}
