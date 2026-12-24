"use client";

import { usePathname } from 'next/navigation';
import { useOpenedChatId } from '@/frontend/hooks/useOpenedChatId';
import { useTheme } from '@/frontend/contexts/ThemeContext';
import { lazyOptional } from '@/frontend/lazy';
import { isChatPage } from '@/frontend/utils/chatAddresses';

const RiverWorld = lazyOptional(() => import('./RiverWorld'), { name: 'RiverWorld' });

export default function LivingWorldGate() {
  const openedChat = useOpenedChatId();
  const isStart = isChatPage(usePathname()) && openedChat === undefined;
  const { landscapeMode, themeHydrated } = useTheme();
  const enabled = themeHydrated && (
    landscapeMode === 'everywhere'
    || (landscapeMode === 'start' && isStart)
  );

  if (!enabled) return null;
  return <RiverWorld />;
}
