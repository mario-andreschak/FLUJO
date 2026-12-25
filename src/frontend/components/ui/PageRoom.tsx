"use client";

import React, { useLayoutEffect, useRef } from 'react';
import styles from './AppFrame.module.css';

/** Tells the page how much room it takes. */
function Strip({ at, children }: { at: 'top' | 'bottom'; children: React.ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = strip.current;
    const page = element?.parentElement;
    if (!element || !page) return undefined;
    const tell = () => page.style.setProperty(`--strip-${at}`, `${element.offsetHeight}px`);
    tell();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(tell);
    observer.observe(element);
    return () => observer.disconnect();
  }, [at]);
  return <div ref={strip} className={styles.strip} data-at={at}>{children}</div>;
}

export interface PageRoomProps {
  /** Stays at the top of the window. */
  above?: React.ReactNode;
  /** Stays at the bottom of the window. */
  below?: React.ReactNode;
  children: React.ReactNode;
}

/** The page, between what stays in view above and below it. */
export default function PageRoom({ above, below, children }: PageRoomProps) {
  return (
    <div className={styles.page}>
      <Strip at="top">{above}</Strip>
      {children}
      <Strip at="bottom">{below}</Strip>
    </div>
  );
}
