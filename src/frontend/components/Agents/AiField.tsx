'use client';

import type { ReactNode } from 'react';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { useModelStates, useStateText, type ModelState, type TestOutcome } from '@/frontend/components/models/page/modelState';
import { PickField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { Model } from '@/shared/types/model';
import type { DetectedSubscription } from '@/shared/types/model/subscriptions';
import { compareNames } from '@/utils/shared/compareNames';

const NOT_TESTED: Readonly<Record<string, TestOutcome>> = {};
const NO_MODELS: readonly Model[] = [];
const NOTHING_FOUND: readonly DetectedSubscription[] = [];
const CANNOT_ANSWER: ReadonlySet<ModelState['kind']> = new Set(['signedOut', 'noKey', 'usedUp', 'noMachine', 'away']);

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
  const found = useReading('found', useSetupServices().subscriptions);
  const stateOf = useModelStates(models ?? NO_MODELS, found.value ?? NOTHING_FOUND, NOT_TESTED);
  const textOf = useStateText();
  const problemOf = (model: Model) => {
    const state = stateOf(model);
    return state && CANNOT_ANSWER.has(state.kind) ? textOf(state) : undefined;
  };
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
