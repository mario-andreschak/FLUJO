'use client';

import { useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { Field, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useOnScreen } from '@/frontend/hooks/useFreshRead';
import { flowService } from '@/frontend/services/flow';
import { Toggle } from '../steps/forms/parts';
import { useAgentEditor } from '../steps/editor';

/** Somebody says what should be different, and an AI changes the agent. Undo brings back what it was. */
export default function ChangeWithAi({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { agent, change, models = [], connectAi } = useAgentEditor();
  const [wish, setWish] = useState('');
  const [ai, setAi] = useState<string>();
  const [mayInstall, setMayInstall] = useState(false);
  const [state, setState] = useState<'idle' | 'working' | { failed: string }>('idle');
  const isOpen = useOnScreen();
  const model = models.find(({ id }) => id === ai) ?? models[0];

  const changeIt = async () => {
    if (!model || !wish.trim()) return;
    setState('working');
    const answer = await flowService.improveFlow(agent, wish.trim(), model.id, { allowInstall: mayInstall });
    if (!isOpen.current) return;
    if (!answer.success) {
      setState({ failed: answer.error });
      return;
    }
    const { name, description, nodes, edges } = answer.flow;
    change(current => ({ ...current, name: name || current.name, ...(description ? { description } : {}), nodes, edges }));
    onClose();
  };

  return (
    <Sheet open title={t('agentEdit.changeWithAi')} onClose={onClose}>
      {models.length === 0 ? (
        <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
          <Typography>{t('agentEdit.model.none')}</Typography>
          <MainButton onClick={() => { onClose(); connectAi(); }}>{t('agentEdit.model.connect')}</MainButton>
        </Stack>
      ) : (
        <Stack component="form" spacing={2.5} onSubmit={event => { event.preventDefault(); void changeIt(); }}>
          <Field autoFocus multiline minRows={4} label={t('agentEdit.changeWithAi.what')} placeholder={t('agentEdit.changeWithAi.example')} value={wish} disabled={state === 'working'} onChange={event => setWish(event.target.value)} />
          <Field select label={t('agentEdit.changeWithAi.by')} value={model?.id ?? ''} disabled={state === 'working'} onChange={event => setAi(event.target.value)}>
            {models.map(item => <MenuItem key={item.id} value={item.id}>{nameOfModel(item)}</MenuItem>)}
          </Field>
          <Toggle label={t('agentEdit.mayInstall')} help={t('agentEdit.mayInstall.help')} checked={mayInstall} onChange={setMayInstall} />
          {typeof state === 'object' && <Typography role="alert" color="error" sx={{ overflowWrap: 'anywhere' }}>{t('agentEdit.changeWithAi.failed', { reason: state.failed })}</Typography>}
          <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <MainButton type="submit" loading={state === 'working'} disabled={!wish.trim()}>{t('agentEdit.changeWithAi.do')}</MainButton>
            <QuietButton onClick={onClose}>{t('common.cancel')}</QuietButton>
          </Stack>
          {state === 'working' && <Typography role="status" variant="body2" color="textSecondary">{t('agentEdit.changeWithAi.working')}</Typography>}
        </Stack>
      )}
    </Sheet>
  );
}
