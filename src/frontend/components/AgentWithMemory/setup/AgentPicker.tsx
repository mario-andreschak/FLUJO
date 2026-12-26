"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { CutText, Field, Found, ItemRow, LongList, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';
import { localizePersonaFlow } from '@/frontend/utils/personaFlowLabels';
import { wordSearch } from '@/utils/shared/wordSearch';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import { useAgentPage } from '../AgentContext';
import type { Target } from './useComposition';

interface AgentPickerProps {
  target: Target | null;
  flows: readonly Flow[];
  coreFlowRef?: string;
  onClose: () => void;
  onUse: (target: Target, flow: Flow) => void;
  onCopy: (target: Target, flow: Flow) => void;
}

function Choices({ target, flows, coreFlowRef, onUse, onCopy }: Omit<AgentPickerProps, 'target' | 'onClose'> & { target: Target }) {
  const { t } = useI18n();
  const { id, detail } = useAgentPage();
  const [query, setQuery] = useState('');
  const matches = wordSearch(query);
  const offered = flows
    .filter(({ id: flowId, personaOwnership }) => !personaOwnership || (
      target.kind === 'new' && personaOwnership.personaId === id && flowId !== coreFlowRef
    ))
    .map((flow) => ({ ...localizePersonaFlow(flow, detail.persona, t), isPart: Boolean(flow.personaOwnership), personaOwnership: undefined }));
  const names = distinctFlowNames(offered);
  const choices = offered.map((flow) => ({ ...flow, name: names.get(flow.id) ?? flow.name }))
    .filter(({ name, description }) => matches(`${name} ${description ?? ''}`));
  return (
    <Stack spacing={2}>
      <Typography color="textSecondary">{t('agentPage.setup.pickHelp')}</Typography>
      <Field autoFocus type="search" label={t('agentPage.setup.searchAgents')} value={query} onChange={({ target: input }) => setQuery(input.value)} />
      <Found search={query} count={choices.length} />
      {choices.length === 0 ? <Typography color="textSecondary">{t('agentPage.setup.noAgents')}</Typography> : (
        <LongList items={choices} itemKey={(flow) => flow.id}>
          {(flow) => (
            <Stack sx={{ py: 1 }}>
              <ItemRow primary={flow.name} secondary={flow.description ? <CutText lines={2} variant="body2">{flow.description}</CutText> : undefined} />
              <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
                {flow.isPart ? null : (
                  <QuietButton size="small" aria-label={t('agentPage.setup.useNamed', { name: flow.name })} onClick={() => onUse(target, flow)}>
                    {t('agentPage.setup.use')}
                  </QuietButton>
                )}
                <QuietButton size="small" aria-label={t('agentPage.setup.ownCopyNamed', { name: flow.name })} onClick={() => onCopy(target, flow)}>
                  {t('agentPage.setup.ownCopy')}
                </QuietButton>
              </Stack>
            </Stack>
          )}
        </LongList>
      )}
    </Stack>
  );
}

export default function AgentPicker({ target, onClose, ...choices }: AgentPickerProps) {
  const { t } = useI18n();
  return (
    <Sheet open={target !== null} title={t('agentPage.setup.pick')} onClose={onClose}>
      {target ? <Choices target={target} {...choices} /> : null}
    </Sheet>
  );
}
