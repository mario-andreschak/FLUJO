'use client';

import { Stack, Typography } from '@mui/material';
import BuildRounded from '@mui/icons-material/BuildRounded';
import ChatRounded from '@mui/icons-material/ChatRounded';
import DataObjectRounded from '@mui/icons-material/DataObjectRounded';
import LinkRounded from '@mui/icons-material/LinkRounded';
import PsychologyRounded from '@mui/icons-material/PsychologyRounded';
import TuneRounded from '@mui/icons-material/TuneRounded';
import mapValues from 'lodash/mapValues';
import OtherFields, { SavedFields } from '@/frontend/components/shared/setup/OtherFields';
import SetupWindow, { type SetupPart } from '@/frontend/components/shared/setup/SetupWindow';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { connectionOf } from '@/shared/types/model/connection';
import { getModelConfigurationCapabilities } from '@/shared/types/model/provider';
import type { SaveProblem } from '@/frontend/utils/changesStore';
import { ABILITY_FIELDS, MODEL_FIELDS } from './modelFields';
import Abilities from './Abilities';
import MainSettings from './MainSettings';
import ModelConnection, { type ModelConnectionProps } from './ModelConnection';
import { nameOfModel } from './modelOrder';
import MoreSettings, { AlwaysTold } from './MoreSettings';
import OrderSettings from './OrderSettings';
import SaveProblemNote from './SaveProblemNote';

const SHOWN_OPEN = () => undefined;

/** Everything about one AI on one page. Every change is saved by itself, and only the connection has a button. */
export default function ModelSetup({ models, problem, onChange, onTest, onClose, ...connection }: ModelConnectionProps & {
  models: readonly Model[];
  problem?: SaveProblem;
  onChange: (changes: ModelChanges) => void;
  onTest: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { model } = connection;
  const { fallbackPolicy } = model;
  const capabilities = getModelConfigurationCapabilities(model.provider, model.adapter, model.name, model.reasoningEffortOptions);
  const fields = { saved: model, places: MODEL_FIELDS, onChange: (changes: Record<string, unknown>) => onChange(mapValues(changes, value => value ?? null)) };
  const told: SetupPart = { key: 'told', label: t('aiModels.alwaysTold.label'), icon: <ChatRounded />, content: <AlwaysTold model={model} onChange={onChange} height="min(440px, 50vh)" /> };
  const abilities: SetupPart = {
    key: 'abilities',
    label: t('setup.model.abilities'),
    icon: <BuildRounded />,
    content: (
      <Stack spacing={2.5}>
        <div>
          <Abilities model={model} />
          <Typography variant="body2" color="textSecondary">{t(`aiModels.cost.${connectionOf(model, models).kind}`)}</Typography>
          {!fallbackPolicy && <QuietButton changes onClick={onTest} sx={{ ml: -1.5 }}>{t('aiModels.do.test')}</QuietButton>}
        </div>
        <SavedFields {...fields} names={ABILITY_FIELDS} />
      </Stack>
    ),
  };
  const other: SetupPart = { key: 'other', label: t('setup.other'), icon: <DataObjectRounded />, content: <OtherFields {...fields} /> };
  const parts: SetupPart[] = fallbackPolicy ? [
    { key: 'order', label: t('aiModels.order.label'), icon: <TuneRounded />, content: <OrderSettings model={{ ...model, fallbackPolicy }} models={models} isOpen onOpen={SHOWN_OPEN} onChange={onChange} /> },
    abilities,
    other,
  ] : [
    { key: 'main', label: t('setup.model.main'), icon: <PsychologyRounded />, content: <MainSettings model={model} models={models} capabilities={capabilities} onChange={onChange} /> },
    { key: 'connection', label: t('setup.connection'), icon: <LinkRounded />, content: <ModelConnection {...connection} /> },
    told,
    { key: 'details', label: t('setup.more'), icon: <TuneRounded />, content: <MoreSettings model={model} capabilities={capabilities} onChange={onChange} /> },
    abilities,
    other,
  ];
  return <SetupWindow title={nameOfModel(model)} parts={parts} note={problem && <SaveProblemNote problem={problem} />} onClose={onClose} />;
}
