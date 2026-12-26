'use client';

import { useRef } from 'react';
import { Box, MenuItem, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { Field, ItemRow, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { Toggle } from '../steps/forms/parts';
import type { NewPage } from '../useAgentsAddress';
import type { AgentWish, useBuildAgent } from './useBuildAgent';

const OTHER_WAYS = ['template', 'package', 'memory'] as const satisfies readonly NewPage[];

export interface DescribeAgentProps {
  wish: Partial<AgentWish>;
  onWish: (wish: Partial<AgentWish>) => void;
  building: ReturnType<typeof useBuildAgent>;
  models: Model[] | undefined;
  onConnectAi: () => void;
  /** Makes an agent without anything in it and shows it. */
  onEmpty: () => Promise<void>;
  /** A package somebody gave them as a file. */
  onFile: (file: File) => void;
  onOther: (page: NewPage) => void;
}

/** Say what the agent should do, and an AI builds it. The other ways stand below. */
export default function DescribeAgent({ wish, onWish, building, models, onConnectAi, onEmpty, onFile, onOther }: DescribeAgentProps) {
  const { t, formatList } = useI18n();
  const empty = useDoing();
  const picker = useRef<HTMLInputElement>(null);
  const text = wish.text ?? '';
  const model = models?.find(({ id }) => id === wish.modelId) ?? models?.[0];
  const { isBusy, steps, failed } = building;

  return (
    <Stack spacing={3}>
      <Stack component="form" spacing={2} onSubmit={event => {
        event.preventDefault();
        if (model) void building.build({ text: text.trim(), modelId: model.id, mayInstall: wish.mayInstall ?? false });
      }}>
        <Field
          autoFocus
          multiline
          minRows={4}
          label={t('agents.new.what')}
          placeholder={t('agents.new.example')}
          value={text}
          disabled={isBusy}
          onChange={event => onWish({ ...wish, text: event.target.value })}
        />
        {models?.length === 0 ? (
          <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
            <Typography color="textSecondary">{t('agents.new.noAi')}</Typography>
            <MainButton onClick={onConnectAi}>{t('agentEdit.model.connect')}</MainButton>
          </Stack>
        ) : (
          <>
            <Field select label={t('agents.new.by')} value={model?.id ?? ''} disabled={isBusy} onChange={event => onWish({ ...wish, modelId: event.target.value })}>
              {(models ?? []).map(item => <MenuItem key={item.id} value={item.id}>{nameOfModel(item)}</MenuItem>)}
            </Field>
            <Toggle label={t('agentEdit.mayInstall')} help={t('agentEdit.mayInstall.help')} checked={wish.mayInstall ?? false} onChange={mayInstall => onWish({ ...wish, mayInstall })} />
            <Failed reason={failed}>{t('agents.new.failed')}</Failed>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <MainButton type="submit" loading={isBusy} disabled={!text.trim() || !model}>{t('agents.new.build')}</MainButton>
              {isBusy && <QuietButton onClick={building.stop}>{t('agents.new.stop')}</QuietButton>}
            </Box>
            <Typography role="status" variant="body2" color="textSecondary">
              {isBusy && (steps.length ? t('agents.new.steps', { steps: formatList(steps) }) : t('agents.new.building'))}
            </Typography>
          </>
        )}
      </Stack>
      <Stack component="section" aria-label={t('agents.new.other')} sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
        <ItemRow
          onSelect={empty.isBusy ? undefined : () => void empty.run(onEmpty)}
          primary={t('agents.new.empty')}
          secondary={t('agents.new.empty.about')}
          state={empty.isBusy && <Typography role="status" variant="body2" color="textSecondary">{t('common.loading')}</Typography>}
        />
        {OTHER_WAYS.map(page => <ItemRow key={page} onSelect={() => onOther(page)} primary={t(`agents.new.${page}`)} secondary={t(`agents.new.${page}.about`)} />)}
        <ItemRow onSelect={() => picker.current?.click()} primary={t('agents.new.file')} secondary={t('agents.new.file.about')} />
        <input
          ref={picker}
          type="file"
          accept="application/json,.json"
          hidden
          aria-label={t('agents.new.file')}
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onFile(file);
          }}
        />
        <Failed reason={empty.failed}>{t('agents.new.notMade')}</Failed>
      </Stack>
    </Stack>
  );
}
