'use client';

import { useMemo } from 'react';
import { FileLines } from '@/frontend/components/ChangedFiles/FileLines';
import { TextBlock } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { StepFacts } from '@/shared/utils/stepLineOf';
import { whatStepDid, type StepPart } from '@/shared/utils/whatStepDid';
import styles from './WhatStepDid.module.css';

function Part({ part }: { part: StepPart }) {
  const { t } = useI18n();
  switch (part.kind) {
    case 'asked':
      return <TextBlock text={part.text} label={t('chat.step.did.command')} />;
    case 'text':
      return part.text.trim()
        ? <TextBlock text={part.text} label={part.name ?? t('chat.step.did.answer')} scrolls />
        : <p className={styles.quiet}>{part.code ? t('chat.step.did.nothingButCode', { code: String(part.code) }) : t('chat.step.did.nothing')}</p>;
    case 'lines':
      return part.lines.length > 0 && <FileLines of={part} />;
    case 'fields':
      return (
        <div className={styles.fields} role="group" aria-label={t(`chat.details.steps.${part.of}`)} tabIndex={0}>
          <dl>
            {part.fields.map(({ name, text }, index) => <div key={index}><dt>{name}</dt><dd>{text}</dd></div>)}
          </dl>
        </div>
      );
  }
}

/** What a step did and what came of it, as a person reads it. */
export function WhatStepDid({ step: { toolName, app, arguments: args }, result, failed }: {
  step: StepFacts;
  result?: string;
  failed: boolean;
}) {
  const parts = useMemo(() => whatStepDid({ toolName, app, arguments: args, result, failed }), [toolName, app, args, result, failed]);
  return parts.map((part, index) => (
    <div key={index} className={styles.part}>
      {'name' in part && part.name && <p className={styles.quiet}>{part.name}</p>}
      <Part part={part} />
    </div>
  ));
}
