'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { whenNear } from '@/frontend/hooks/whenNear';
import { giveBoxBack, takeBox } from './boxes';
import styles from './views.module.css';
import { lookAt } from './views';

/**
 * Where a view stands while this is on the page. Nothing may move this element in the document: another order, another tab,
 * folded or large is all said in CSS, because a browser that cannot move a page alive would start it anew.
 */
export function ViewPlace({ view, isShown = true }: {
  view: string;
  /** False behind another tab, or folded away. */
  isShown?: boolean;
}) {
  const place = useRef<HTMLDivElement>(null);
  const [isNear, setIsNear] = useState(false);
  useLayoutEffect(() => {
    const element = place.current!;
    takeBox(view, element);
    return () => giveBoxBack(view, element);
  }, [view]);
  useEffect(() => whenNear(place.current!, setIsNear), []);
  useEffect(() => isShown && isNear ? lookAt(view) : undefined, [view, isShown, isNear]);
  return <div ref={place} className={styles.place} data-view={view} />;
}
