'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import UsedByList from '@/frontend/components/shared/UsedByList';
import ChangeHistoryDialog from '@/frontend/components/shared/sharedEditing/ChangeHistoryDialog';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import { isA2AModel, runsElsewhere } from '@/shared/a2aModels';
import type { Model } from '@/shared/types/model';
import { modelApiName } from '@/shared/types/model/apiName';
import type { ModelChanges } from '@/shared/types/model/changes';
import { isOwnerCredentialBoundModel } from '@/shared/types/model/model';
import { getModelConfigurationCapabilities } from '@/shared/types/model/provider';
import type { WhereUsedRef } from '@/utils/shared/whereUsed';
import type { KeyAnswer } from '@/shared/types/model/keyCheck';
import type { ConnectionDraft } from './connectionDraft';
import ConnectionForm from './ConnectionForm';
import MainSettings from './MainSettings';
import { connectionLine } from './modelFacts';
import { connectionOf } from '@/shared/types/model/connection';
import { nameOfModel } from './modelOrder';
import { GoneLine } from '@/frontend/components/trash/Gone';
import { isBroken, useStateText, type ModelState } from './modelState';
import type { SaveProblem } from '@/frontend/utils/changesStore';
import MoreSettings from './MoreSettings';
import OrderSettings from './OrderSettings';

/** What the person came to put right. Each click is a new one, so it leads there again. */
export interface Repairing { id: string; what: keyof typeof WHERE_TO_REPAIR }

const WHERE_TO_REPAIR = { key: '[name="ApiKey"]', address: '[name="baseUrl"]', settings: '[role="combobox"], input' };

export interface ModelDetailsProps {
  model: Model;
  models: readonly Model[];
  state?: ModelState;
  problem?: SaveProblem;
  usedBy?: readonly WhereUsedRef[];
  /** Everything that can be done with the whole AI. */
  menu: ReactNode;
  isTechnicalOpen: boolean;
  onTechnical: (open: boolean) => void;
  repairing?: Repairing;
  /** The connection as typed and not saved yet. */
  draft?: ConnectionDraft;
  onDraft: (draft: ConnectionDraft | undefined) => void;
  onChange: (changes: ModelChanges) => void;
  /** Resolves to what went wrong, or to nothing. */
  onSaveConnection: (changes: ModelChanges) => Promise<string | undefined>;
  keyAnswer?: KeyAnswer | 'asking';
  onRepair: () => void;
  onTest: () => void;
  /** An older version was brought back. */
  onRestored: () => void;
}

/** What an AI can do, as far as its provider says. */
function Abilities({ model }: { model: Model }) {
  const { t, formatList, formatNumber } = useI18n();
  const can = [
    ...(model.supportsTools === false ? [t('aiModels.ability.noApps')] : [t('aiModels.ability.apps')]),
    ...(model.visionInputCapability === 'supported' ? [t('aiModels.ability.pictures')] : []),
    ...(model.contextWindow ? [t('aiModels.ability.memory', { count: formatNumber(model.contextWindow) })] : []),
  ];
  return (
    <Typography variant="body2" color="textSecondary">
      {formatList(can)}{model.supportsTools === false && `. ${t('aiModels.notForNewChats')}`}
    </Typography>
  );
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
  const isElsewhere = runsElsewhere(model);
  const { fallbackPolicy } = model;

  return (
    <Stack component="section" aria-labelledby={titleId} data-ask-flujo-model-id={model.id} spacing={2.5} sx={{ minWidth: 0, pb: 4 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Typography id={titleId} component="h2" variant="h2" sx={{ overflowWrap: 'anywhere' }}>{nameOfModel(model)}</Typography>
          <Typography variant="body2" color="textSecondary">
            {connectionLine(connection, { t })}
            {state && !isBroken(state) && state.kind !== 'noMachine' ? `. ${stateText(state)}.` : ''}
          </Typography>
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
            {problem && !problem.refused && <Typography variant="body2" color="error">{t('ui.savesLater')}</Typography>}
            {problem?.refused && <Failed reason={problem.message}>{t('aiModels.notSaved')}</Failed>}
          </div>
        </div>
        {menu}
      </Stack>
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
              {isElsewhere && <Typography color="textSecondary">{t(isA2AModel(model) ? 'models.outside.modalInfo' : 'models.fleet.modalInfo')}</Typography>}
              {isOwnerCredentialBoundModel(model) && <Typography color="textSecondary">{t('aiModels.ownerBound')}</Typography>}
              {!isElsewhere && !isOwnerCredentialBoundModel(model) && (
                <ConnectionForm model={model} draft={props.draft} onDraft={props.onDraft} onSave={props.onSaveConnection} keyAnswer={props.keyAnswer} />
              )}
              {connection.kind === 'plan' && <AllowanceBar modelIds={[model.id]} />}
              <div>
                <Typography component="h4" sx={{ fontWeight: 570 }}>{t('aiModels.abilities')}</Typography>
                <Abilities model={model} />
                <Typography variant="body2" color="textSecondary">{t(`aiModels.cost.${connection.kind}`)}</Typography>
                <QuietButton changes onClick={props.onTest}>{t('aiModels.do.test')}</QuietButton>
              </div>
              <MoreSettings model={model} capabilities={capabilities} onChange={onChange} />
              <Typography variant="body2" color="textSecondary">{t('common.programName', { name: modelApiName(model) })}</Typography>
            </Stack>
          </Fold>
        </>
      )}
      {usedBy && <UsedByList refs={usedBy} title={tp('aiModels.usedBy', usedBy.length, { count: usedBy.length })} unused={t('whereUsed.modelUnused')} />}
      {hasManyPeople && (
        <>
          <QuietButton onClick={() => setIsHistoryOpen(true)} sx={{ alignSelf: 'flex-start' }}>{t('common.whoChangedWhat')}</QuietButton>
          <ChangeHistoryDialog open={isHistoryOpen} kind="model" itemId={model.id} onClose={() => setIsHistoryOpen(false)} onRestored={props.onRestored} />
        </>
      )}
    </Stack>
  );
}
