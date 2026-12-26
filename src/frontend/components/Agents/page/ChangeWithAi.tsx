'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { Field, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsShown } from '@/frontend/hooks/useIsShown';
import { flowService } from '@/frontend/services/flow';
import { mergeFlows } from '@/shared/utils/mergeFlows';
import AiField from '../AiField';
import { Toggle } from '../steps/forms/parts';
import { useAgentEditor } from '../steps/editor';

/** Somebody says what should be different, and an AI changes the agent. It goes on while the sheet is closed. Undo brings back what it was. */
export default function ChangeWithAi({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const { agent, changeWithUndo, tellFailure, models = [], connectAi } = useAgentEditor();
  const [wish, setWish] = useState('');
  const [ai, setAi] = useState<string>();
  const [mayInstall, setMayInstall] = useState(false);
  const [state, setState] = useState<'idle' | 'working' | { failed: string }>('idle');
  const isShown = useIsShown(isOpen);
  const model = models.find(({ id }) => id === ai) ?? models[0];

  const changeIt = async () => {
    if (!model || !wish.trim()) return;
    setState('working');
    const answer = await flowService.improveFlow(agent, wish.trim(), model.id, { allowInstall: mayInstall });
    if (!answer.success) {
      setState({ failed: answer.error });
      if (!isShown.current) tellFailure(t('agentEdit.changeWithAi.notDone', { name: agent.name }), answer.error);
      return;
    }
    const { name, description, nodes, edges } = answer.flow;
    const changed = { ...agent, name: name || agent.name, ...(description ? { description } : {}), nodes, edges };
    changeWithUndo(current => mergeFlows(agent, changed, current).flow, agent.name, t('agentEdit.changeWithAi.done'));
    setState('idle');
    setWish('');
    if (isShown.current) onClose();
  };

  return (
    <Sheet open={isOpen} title={t('agentEdit.changeWithAi')} onClose={onClose}>
      {models.length === 0 ? (
        <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
          <Typography>{t('agentEdit.model.none')}</Typography>
          <MainButton onClick={() => { onClose(); connectAi(); }}>{t('agentEdit.model.connect')}</MainButton>
        </Stack>
      ) : (
        <Stack component="form" spacing={2.5} onSubmit={event => { event.preventDefault(); void changeIt(); }}>
          <Field autoFocus multiline minRows={4} label={t('agentEdit.changeWithAi.what')} placeholder={t('agentEdit.changeWithAi.example')} value={wish} disabled={state === 'working'} onChange={event => setWish(event.target.value)} />
          <AiField label={t('agentEdit.changeWithAi.by')} models={models} value={model?.id} disabled={state === 'working'} onPick={({ id }) => setAi(id)} />
          <Toggle label={t('agentEdit.mayInstall')} help={t('agentEdit.mayInstall.help')} checked={mayInstall} onChange={setMayInstall} />
          <Failed reason={typeof state === 'object' ? state.failed : undefined}>{t('agentEdit.changeWithAi.failed')}</Failed>
          <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <MainButton type="submit" loading={state === 'working'} disabled={!wish.trim()}>{t('agentEdit.changeWithAi.do')}</MainButton>
            <QuietButton onClick={onClose}>{t(state === 'working' ? 'ui.close' : 'common.cancel')}</QuietButton>
          </Stack>
          {state === 'working' && <Typography role="status" variant="body2" color="textSecondary">{t('agentEdit.changeWithAi.working')}</Typography>}
        </Stack>
      )}
    </Sheet>
  );
}
