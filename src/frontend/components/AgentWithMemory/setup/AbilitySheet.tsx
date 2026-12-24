"use client";

import React from 'react';
import { Alert, Stack, Typography } from '@mui/material';
import { Fold, ItemRow, LongList, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';
import { localizePersonaFlow } from '@/frontend/utils/personaFlowLabels';
import { personaFlowBuilderUrl, personaReturnPath } from '@/frontend/utils/personaFlowNavigation';
import type { BehaviorBinding, PersonaBehaviorFlowCard, PersonaFlowCard } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import SavedField from '../SavedField';
import type { CompositionChanges } from './useComposition';

export interface Shown {
  card: PersonaFlowCard;
  title: string;
  /** Missing for the steps of the agent itself, which have no name of their own. */
  ability?: PersonaBehaviorFlowCard;
  binding?: BehaviorBinding;
}

function Versions({ binding, changes }: { binding: BehaviorBinding; changes: CompositionChanges }) {
  const { t, formatDate } = useI18n();
  const { detail } = useAgentPage();
  const versions = detail.behaviorRevisions
    .filter(({ behaviorId }) => behaviorId === binding.id)
    .sort((left, right) => right.revision - left.revision);
  if (versions.length === 0) return null;
  return (
    <Fold title={t('agentPage.setup.versions', { count: versions.length })}>
      <LongList items={versions} itemKey={({ id }) => id}>
        {(version) => (
          <ItemRow
            primary={t('agentPage.setup.version', { version: version.revision })}
            secondary={(
              <>
                {localizePersonaFlow(version.flowSnapshot as Flow, detail.persona, t).name}
                {' · '}
                {formatDate(version.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}
                {version.contentHash
                  ? <Fold title={t('ui.details')}>{t('personas.behaviors.versionFingerprint', { hash: version.contentHash })}</Fold>
                  : null}
              </>
            )}
            trailing={version.id === binding.activeRevisionId
              ? <Typography variant="body2" color="textSecondary">{t('agentPage.setup.inUse')}</Typography>
              : <QuietButton size="small" onClick={() => void changes.useVersion(binding, version.id)}>{t('agentPage.setup.useVersion')}</QuietButton>}
          />
        )}
      </LongList>
    </Fold>
  );
}

function Details({ shown: { card, ability, binding }, changes }: { shown: Shown; changes: CompositionChanges }) {
  const { t } = useI18n();
  const { id, detail } = useAgentPage();
  const flow = card.flow ? localizePersonaFlow(card.flow as Flow, detail.persona, t) : null;
  return (
    <Stack useFlexGap spacing={2.5}>
      {ability ? (
        <SavedField
          field={`ability/${ability.ref}`}
          label={t('agentPage.setup.name')}
          stored={ability.name}
          problem={(value) => (value.trim() ? undefined : t('agentPage.setup.needsName'))}
          save={(name) => changes.rename(ability.ref, name.trim())}
          slotProps={{ htmlInput: { maxLength: 160 } }}
        />
      ) : <Typography color="textSecondary">{t('agentPage.setup.stepsHelp')}</Typography>}
      {ability?.slotKey === 'maintain_memory' ? <Typography color="textSecondary">{t('agentPage.setup.memoryUpkeepHelp')}</Typography> : null}
      <Stack useFlexGap spacing={0.5} sx={{ alignItems: 'flex-start' }}>
        <Typography sx={{ fontWeight: 570 }}>{flow?.name ?? t('agentPage.setup.agentMissing')}</Typography>
        {flow?.description ? <Typography color="textSecondary">{flow.description}</Typography> : null}
        {flow ? (
          <QuietButton sx={{ ml: -1.5 }} href={personaFlowBuilderUrl(card.effectiveFlowRef, personaReturnPath(id))}>{t('agentPage.setup.openSteps')}</QuietButton>
        ) : null}
      </Stack>
      {card.readiness.state === 'invalid' ? (
        <Alert severity="warning">
          {t('agentPage.setup.repairHelp')}
          {card.readiness.issues.length > 0 ? (
            <Fold title={t('ui.details')}>
              {card.readiness.issues.map((issue) => <Typography key={issue} variant="body2" sx={{ overflowWrap: 'anywhere' }}>{issue}</Typography>)}
            </Fold>
          ) : null}
        </Alert>
      ) : null}
      {binding ? <Versions binding={binding} changes={changes} /> : null}
    </Stack>
  );
}

export default function AbilitySheet({ shown, changes, onClose }: { shown: Shown | null; changes: CompositionChanges; onClose: () => void }) {
  return (
    <Sheet open={shown !== null} title={shown?.title ?? ''} onClose={onClose}>
      {shown ? <Details key={shown.ability?.ref ?? 'steps'} shown={shown} changes={changes} /> : null}
    </Sheet>
  );
}
