"use client";

import { useState } from 'react';
import { Field, Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** Asks what a folder is called. With `name` it gets another one. */
export default function FolderName({ name = '', onName, onClose }: { name?: string; onName: (name: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [typed, setTyped] = useState(name);
  const wanted = typed.trim();
  const isReady = wanted !== '' && wanted !== name;
  const done = () => {
    if (!isReady) return;
    onClose();
    onName(wanted);
  };
  return (
    <span onClick={(event) => event.stopPropagation()}>
      <Question
        open
        title={t(name ? 'folderAssign.renameTitle' : 'folderAssign.newTitle')}
        actionLabel={t(name ? 'common.save' : 'common.create')}
        safeLabel={t('common.cancel')}
        isActionOff={!isReady}
        onAction={done}
        onClose={onClose}
      >
        <Field
          autoFocus
          label={t('folderAssign.name')}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            done();
          }}
        />
      </Question>
    </span>
  );
}
