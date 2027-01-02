'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Stack, Typography } from '@mui/material';
import UsedByList from '@/frontend/components/shared/UsedByList';
import ChangeHistoryDialog from '@/frontend/components/shared/sharedEditing/ChangeHistoryDialog';
import { DetailsHead, Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import type { Model } from '@/shared/types/model';
import { modelApiName } from '@/shared/types/model/apiName';
import type { ModelChanges } from '@/shared/types/model/changes';
import { getModelConfigurationCapabilities } from '@/shared/types/model/provider';
import type { WhereUsedRef } from '@/utils/shared/whereUsed';
import Abilities from './Abilities';
import MainSettings from './MainSettings';
import { connectionLine } from './modelFacts';
import { connectionOf } from '@/shared/types/model/connection';
import { nameOfModel } from './modelOrder';
import { GoneLine } from '@/frontend/components/trash/Gone';
import { isBroken, useStateText, type ModelState } from './modelState';
import type { SaveProblem } from '@/frontend/utils/changesStore';
import ModelConnection, { type ModelConnectionProps } from './ModelConnection';
import MoreSettings, { AlwaysTold } from './MoreSettings';
import OrderSettings from './OrderSettings';
import SaveProblemNote from './SaveProblemNote';

/** What the person came to put right. Each click is a new one, so it leads there again. */
export interface Repairing { id: string; what: keyof typeof WHERE_TO_REPAIR }

const WHERE_TO_REPAIR = { key: '[name="ApiKey"]', address: '[name="baseUrl"]', settings: '[role="combobox"], input' };

export interface ModelDetailsProps extends ModelConnectionProps {
  models: readonly Model[];
  state?: ModelState;
  problem?: SaveProblem;
  usedBy?: readonly WhereUsedRef[];
  /** Everything that can be done with the whole AI. */
  menu: ReactNode;
  isTechnicalOpen: boolean;
  onTechnical: (open: boolean) => void;
  repairing?: Repairing;
  onChange: (changes: ModelChanges) => void;
  /** Opens everything about it in a window. */
  onSetup: () => void;
  onRepair: () => void;
  onTest: () => void;
  /** An older version was brought back. */
  onRestored: () => void;
}

/** Everything about one AI. Every change is saved by itself. */
export default function ModelDetails(props: ModelDetailsProps) {
  const { model, models, state, problem, usedBy, menu, repairing, onChange } = props;
  const { t, tp, formatList } = useI18n();
  const stateText = useStateText();
  const titleId = useId();
  const { enabled: hasManyPeople, others } = useEditLease('model', model.id, true);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [cameBackToDraft, setCameBackToDraft] = useState(props.draft !== undefined);
  const technical = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const field = repairing && technical.current?.querySelector<HTMLElement>(WHERE_TO_REPAIR[repairing.what]);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'center' });
  }, [repairing]);
  const connection = connectionOf(model, models);
  const capabilities = getModelConfigurationCapabilities(model.provider, model.adapter, model.name, model.reasoningEffortOptions);
  const { fallbackPolicy } = model;

  return (
    <Stack component="section" aria-labelledby={titleId} data-ask-flujo-model-id={model.id} spacing={2.5} sx={{ minWidth: 0, pb: 4 }}>
      <DetailsHead
        id={titleId}
        name={nameOfModel(model)}
        about={`${connectionLine(connection, { t })}${state && !isBroken(state) && state.kind !== 'noMachine' ? `. ${stateText(state)}.` : ''}`}
        menu={menu}
        onSetup={props.onSetup}
      />
      {state?.kind === 'noMachine' && <GoneLine gone={state.machine} />}
      {isBroken(state) && (
        <Typography variant="body2" color="error">
          {stateText(state)}{' '}
          <QuietButton changes size="small" onClick={props.onRepair}>{t(`aiModels.repair.${state.kind}`)}</QuietButton>
        </Typography>
      )}
      <div aria-live="polite">
        {others.length > 0 && (
          <Typography variant="body2" color="textSecondary">{t('ui.alsoChanging', { names: formatList(others.map(({ name }) => name)) })}</Typography>
        )}
        {problem && <SaveProblemNote problem={problem} />}
      </div>
      {fallbackPolicy ? (
        <OrderSettings
          model={{ ...model, fallbackPolicy }}
          models={models}
          isOpen={props.isTechnicalOpen}
          onOpen={props.onTechnical}
          onChange={onChange}
        />
      ) : (
        <>
          <MainSettings model={model} models={models} capabilities={capabilities} onChange={onChange} />
          <Fold title={t('aiModels.details.signIn')} open={props.isTechnicalOpen || repairing !== undefined || cameBackToDraft} onToggle={isOpen => { setCameBackToDraft(false); props.onTechnical(isOpen); }}>
            <Stack ref={technical} spacing={3}>
              <ModelConnection model={model} draft={props.draft} onDraft={props.onDraft} onSaveConnection={props.onSaveConnection} keyAnswer={props.keyAnswer} />
              <div>
                <Typography component="h4" sx={{ fontWeight: 570 }}>{t('aiModels.abilities')}</Typography>
                <Abilities model={model} />
                <Typography variant="body2" color="textSecondary">{t(`aiModels.cost.${connection.kind}`)}</Typography>
                <QuietButton changes onClick={props.onTest}>{t('aiModels.do.test')}</QuietButton>
              </div>
              <MoreSettings model={model} capabilities={capabilities} onChange={onChange}>
                <div>
                  <Typography component="h4" sx={{ fontWeight: 570, mb: 0.75 }}>{t('aiModels.alwaysTold.label')}</Typography>
                  <AlwaysTold model={model} onChange={onChange} />
                </div>
              </MoreSettings>
              <Typography variant="body2" color="textSecondary">{t('common.programName', { name: modelApiName(model) })}</Typography>
            </Stack>
          </Fold>
        </>
      )}
      {usedBy && <UsedByList refs={usedBy} title={tp('aiModels.usedBy', usedBy.length, { count: usedBy.length })} />}
      {hasManyPeople && (
        <>
          <QuietButton onClick={() => setIsHistoryOpen(true)} sx={{ alignSelf: 'flex-start' }}>{t('common.whoChangedWhat')}</QuietButton>
          <ChangeHistoryDialog open={isHistoryOpen} kind="model" itemId={model.id} onClose={() => setIsHistoryOpen(false)} onRestored={props.onRestored} />
        </>
      )}
    </Stack>
  );
}
