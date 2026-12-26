'use client';

import type { ReactNode } from 'react';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { useWhyNoAnswer } from '@/frontend/components/models/page/modelState';
import { PickField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { compareNames } from '@/utils/shared/compareNames';

const NO_MODELS: readonly Model[] = [];

interface AiFieldProps {
  label: string;
  help?: ReactNode;
  error?: ReactNode;
  models: readonly Model[] | undefined;
  value: string | undefined;
  onPick: (model: Model) => void;
  /** Offers to connect another one. */
  onConnect?: () => void;
  disabled?: boolean;
}

/** Which AI. The list is in the order of their names and says which ones cannot answer now. */
export default function AiField({ models, onPick, onConnect, ...field }: AiFieldProps) {
  const { t } = useI18n();
  const problemOf = useWhyNoAnswer(models ?? NO_MODELS);
  return (
    <PickField
      {...field}
      placeholder={t(models ? 'agentEdit.model.choose' : 'common.loading')}
      options={models?.map(model => ({ id: model.id, name: nameOfModel(model), problem: problemOf(model) })).toSorted((a, b) => compareNames(a.name, b.name))}
      onPick={id => { const picked = models?.find(model => model.id === id); if (picked) onPick(picked); }}
      action={onConnect && { label: t('agentEdit.model.another'), onSelect: onConnect }}
    />
  );
}
