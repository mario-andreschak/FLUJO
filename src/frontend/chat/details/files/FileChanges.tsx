'use client';

import { useState } from 'react';
import { visuallyHidden } from '@mui/utils';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Quiet, Section, Waiting } from '../pieces';
import type { ItemProps } from '../types';
import { STEPS_AT_ONCE, useFiles, type Change } from './changes';
import { Counts } from './Counts';
import type { PatchLine } from './patch';
import styles from './Files.module.css';

const LINES_AT_ONCE = 400;

const signOf: Record<PatchLine['kind'], string> = { added: '+', removed: '−', same: '', gap: '' };

function Lines({ change }: { change: Change }) {
  const { t, formatNumber } = useI18n();
  const [shown, setShown] = useState(LINES_AT_ONCE);
  const hidden = change.lines.length - shown;
  if (change.isBinary) return <Quiet>{t('chat.details.file.binary')}</Quiet>;
  if (!change.lines.length) return <Quiet>{t('chat.details.file.sameText')}</Quiet>;
  return (
    <>
      <div className={styles.lines} role="group" aria-label={t('chat.details.file.differences')} tabIndex={0}>
        {change.lines.slice(0, shown).map(({ kind, text, number }, index) => (
          <div key={index} className={styles[kind]}>
            <span className={styles.number}>{number}</span>
            <span className={styles.sign} aria-hidden="true">{signOf[kind]}</span>
            {(kind === 'added' || kind === 'removed') && (
              <span style={visuallyHidden}>{t(`chat.details.file.line.${kind}`)}</span>
            )}
            <span className={styles.text}>{kind === 'gap' ? `… ${text}` : text}</span>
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

/** What every step of the work changed in one file, newest first. */
export default function FileChanges({ chatId, id: path }: ItemProps) {
  const { t, formatDate, formatNumber } = useI18n();
  const [steps, setSteps] = useState(STEPS_AT_ONCE);
  const copy = useFiles(chatId, steps);
  const file = copy.value?.changed.find(changed => changed.path === path);
  return (
    <>
      <Waiting copy={copy} />
      <p className={styles.path}>{path}</p>
      {copy.value && !file && <Quiet>{t('chat.details.file.notKept')}</Quiet>}
      {file?.changes.map(change => (
        <Section
          key={change.step.id}
          title={[change.step.name, formatDate(change.step.at, { dateStyle: 'short', timeStyle: 'short' })].filter(Boolean).join(' · ')}
        >
          <p className={styles.facts}>
            {change.kind !== 'changed' && <span>{t(`chat.details.file.${change.kind}`)}</span>}
            {change.before && <span>{t('chat.details.file.before', { path: change.before })}</span>}
            <Counts of={change} />
          </p>
          <Lines change={change} />
        </Section>
      ))}
      {copy.value && copy.value.earlier > 0 && (
        <QuietButton size="small" onClick={() => setSteps(count => count * 2)}>
          {t('chat.details.file.earlier', { count: formatNumber(copy.value.earlier) })}
        </QuietButton>
      )}
    </>
  );
}
