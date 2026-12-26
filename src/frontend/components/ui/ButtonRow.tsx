"use client";

import React, { useLayoutEffect, useRef } from 'react';
import styles from './ButtonRow.module.css';

const BELOW = 'data-below-each-other';

function hasSecondLine({ children: [first, ...others] }: HTMLElement) {
  if (!(first instanceof HTMLElement)) return false;
  const end = first.offsetTop + first.offsetHeight;
  return others.some(other => (other as HTMLElement).offsetTop >= end);
}

/** Buttons that belong together: all side by side, or all below each other where there is no room for that. */
export default function ButtonRow({ className = '', ...props }: React.ComponentProps<'div'>) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      element.toggleAttribute(BELOW, false);
      element.toggleAttribute(BELOW, hasSecondLine(element));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.children]);
  return <div {...props} ref={row} className={`${styles.row} ${className}`} />;
}
