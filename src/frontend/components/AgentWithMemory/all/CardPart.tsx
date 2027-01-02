'use client';

import { useId, type ReactNode } from 'react';
import Link from 'next/link';
import { CutText } from '@/frontend/components/ui';
import styles from './AllAgents.module.css';

/** A part of a card below its small headline. */
export function CardPart({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={styles.part}>
      <h4 id={id}>{title}</h4>
      {children}
    </section>
  );
}

/** One thing in a card: its name leads to it, and what is to be known about it and can be done with it stands below. */
export function CardLine({ href, title, detail, children }: { href?: string; title: string; detail?: ReactNode; children?: ReactNode }) {
  const name = <CutText lines={2} variant="body2">{title}</CutText>;
  return (
    <div className={styles.line}>
      {href ? <Link href={href}>{name}</Link> : name}
      {detail ? <p>{detail}</p> : null}
      {children ? <div className={styles.buttons}>{children}</div> : null}
    </div>
  );
}
