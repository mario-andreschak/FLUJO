import { useEffect } from 'react';
import { useFrame } from '@/frontend/components/ui';

/** A step that points at something in the left column opens it where it is behind the menu button. */
export function useColumnInView(target: string | undefined): void {
  const frame = useFrame();
  const isAway = frame?.column === 'away';
  const openColumn = frame?.openColumn;
  const done = frame?.done;
  const pointsAtColumn = target?.includes('"nav-') ?? false;
  useEffect(() => {
    if (!pointsAtColumn || !isAway) return undefined;
    openColumn?.();
    return done;
  }, [pointsAtColumn, isAway, openColumn, done]);
}
