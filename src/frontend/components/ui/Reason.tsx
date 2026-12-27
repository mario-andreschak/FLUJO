"use client";

import React from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonParts } from '@/frontend/utils/request';
import Fold from './Fold';
import Raw from './Raw';

/** Why something did not work, in the person's language. The words of the program stand behind "Details". */
export default function Reason({ children, says, fold }: {
  /** What `reasonOf` or a `RequestError` tells. */
  children: string;
  /** What did not work, in a sentence. */
  says?: React.ReactNode;
  /** Where "Details" is something else already: the name of what the words of the program stand behind. */
  fold?: string;
}) {
  const { t } = useI18n();
  const why = reasonParts(children);
  return (
    <>
      {says}{says && why.says && ' '}{why.says ?? (says ? undefined : t('chat.page.didNotWork'))}
      {why.details && <Fold title={fold ?? t('ui.details')}><Raw text={why.details} /></Fold>}
    </>
  );
}
