"use client";

import { usePathname } from 'next/navigation';
import { useTheme } from '@/frontend/contexts/ThemeContext';
import { lazyOptional } from '@/frontend/lazy';

const RiverWorld = lazyOptional(() => import('./RiverWorld'), { name: 'RiverWorld' });

export default function LivingWorldGate() {
  const pathname = usePathname();
  const { landscapeMode, themeHydrated } = useTheme();
  const enabled = themeHydrated && (
    landscapeMode === 'everywhere'
    || (landscapeMode === 'start' && pathname === '/')
  );

  if (!enabled) return null;
  return <RiverWorld />;
}
