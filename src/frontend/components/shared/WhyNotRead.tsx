"use client";

import React from 'react';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonOf, reasonParts, RequestError, ToldError } from '@/frontend/utils/request';

/** Says why something could not be read, and that FLUJO keeps trying where that can help. */
export default function WhyNotRead({ cause }: { cause: unknown }) {
  const { t } = useI18n();
  const reason = reasonOf(cause);
  const hasBroken = cause instanceof RequestError && cause.status >= 500 && !cause.told;
  if (cause instanceof ToldError && !hasBroken) return <Reason>{reason}</Reason>;
  return <Reason says={hasBroken ? t('notRead.error', { status: cause.status }) : t('refused.later')}>{reasonParts(reason).details ?? ''}</Reason>;
}
