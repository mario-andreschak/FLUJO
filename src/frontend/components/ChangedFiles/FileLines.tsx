'use client';

import { useState } from 'react';
import { visuallyHidden } from '@mui/utils';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChangedLine, FileStep } from '@/shared/types/earlierFiles';
import styles from './ChangedFiles.module.css';

const LINES_AT_ONCE = 400;

const signOf: Record<ChangedLine['kind'], string> = { added: '+', removed: '−', same: '', gap: '' };

/** The lines of a file that came and went, or why there are none to show. */
export function FileLines({ of: { lines, noLines } }: { of: Pick<FileStep, 'lines' | 'noLines'> }) {
  const { t, formatNumber } = useI18n();
  const [shown, setShown] = useState(LINES_AT_ONCE);
  const hidden = lines.length - shown;
  const isNumbered = lines.some(({ number }) => number !== undefined);
  if (noLines) return <p className={styles.quiet}>{t(`files.${noLines}`)}</p>;
  if (lines.length === 0) return <p className={styles.quiet}>{t('files.sameText')}</p>;
  return (
    <>
      <div className={styles.lines} role="group" aria-label={t('files.differences')} tabIndex={0}>
        {lines.slice(0, shown).map(({ kind, text, number }, index) => (
          <div key={index} className={styles[kind]}>
            {isNumbered && <span className={styles.number}>{number}</span>}
            <span className={styles.sign} aria-hidden="true">{signOf[kind]}</span>
            {(kind === 'added' || kind === 'removed') && <span style={visuallyHidden}>{t(`files.line.${kind}`)}</span>}
            <span>{kind === 'gap' ? '…' : text}</span>
          </div>
        ))}
      </div>
      {hidden > 0 && (
        <QuietButton size="small" onClick={() => setShown(count => count * 2)}>
          {t('chat.details.showMore', { count: formatNumber(hidden) })}
        </QuietButton>
      )}
    </>
  );
}
