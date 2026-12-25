'use client';

import type { ReactNode } from 'react';
import { Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import styles from './Setup.module.css';

/** Leads to a page of the sheet and says what is chosen there. */
export function OpenRow({ label, value, onOpen }: { label: string; value: string; onOpen: () => void }) {
  return (
    <button type="button" className={styles.openRow} onClick={onOpen}>
      <span>
        <span className={styles.label}>{label}</span>
        <span className={styles.value}>{value}</span>
      </span>
      <ChevronRightRounded fontSize="small" />
    </button>
  );
}

export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={styles.part}>
      <Typography component="h3" className={styles.label}>{title}</Typography>
      {children}
    </section>
  );
}
