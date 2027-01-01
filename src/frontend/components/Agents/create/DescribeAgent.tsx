'use client';

import { useRef } from 'react';
import { Stack, Typography } from '@mui/material';
import AddCircleOutlineRounded from '@mui/icons-material/AddCircleOutlineRounded';
import ArticleOutlined from '@mui/icons-material/ArticleOutlined';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import PsychologyOutlined from '@mui/icons-material/PsychologyOutlined';
import UploadFileRounded from '@mui/icons-material/UploadFileRounded';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { ChoiceRow, Field, MainButton, QuietButton, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { endedWords } from '@/frontend/utils/waitingWords';
import { isModelGone } from '@/shared/noSuchAi';
import type { Model } from '@/shared/types/model';
import AiField from '../AiField';
import { Toggle } from '../steps/forms/parts';
import type { NewPage } from '../useAgentsAddress';
import { aiOfNewAgent } from './newAgent';
import type { AgentWish, useBuildAgent } from './useBuildAgent';

const OTHER_WAYS = [
  { page: 'template', Icon: ArticleOutlined },
  { page: 'package', Icon: Inventory2Outlined },
  { page: 'memory', Icon: PsychologyOutlined },
] as const satisfies readonly { page: NewPage; Icon: typeof ArticleOutlined }[];

export interface DescribeAgentProps {
  wish: Partial<AgentWish>;
  onWish: (wish: Partial<AgentWish>) => void;
  building: ReturnType<typeof useBuildAgent>;
  models: Model[] | undefined;
  onConnectAi: () => void;
  onEmpty: () => Promise<void>;
  onFile: (file: File) => void;
  onOther: (page: NewPage) => void;
}

export default function DescribeAgent({ wish, onWish, building, models, onConnectAi, onEmpty, onFile, onOther }: DescribeAgentProps) {
  const { t, formatList, locale } = useI18n();
  const empty = useDoing();
  const picker = useRef<HTMLInputElement>(null);
  const text = wish.text ?? '';
  const model = models?.find(({ id }) => id === wish.modelId) ?? aiOfNewAgent(models ?? []);
  const { isBusy, steps, failed, refused } = building;
  const asked = refused && models?.find(({ id }) => id === refused.modelId);
  const isGone = refused && asked && isModelGone(asked.name, refused.lastError);
  const why = refused && endedWords({ lastError: refused.lastError, source: 'chat' }, { t, locale });

  return (
    <Stack component="form" spacing={3} onSubmit={event => {
      event.preventDefault();
      if (model) void building.build({ text: text.trim(), modelId: model.id, mayInstall: wish.mayInstall ?? false });
    }}>
      <Stack spacing={2}>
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
          <Typography color="textSecondary">{t('agents.new.noAi')}</Typography>
        ) : (
          <>
            <AiField label={t('agents.new.by')} models={models} value={model?.id} disabled={isBusy} onPick={({ id }) => onWish({ ...wish, modelId: id })} />
            <Toggle label={t('agentEdit.mayInstall')} help={t('agentEdit.mayInstall.help')} checked={wish.mayInstall ?? false} onChange={mayInstall => onWish({ ...wish, mayInstall })} />
            <Failed
              reason={failed}
              action={refused && why?.isInAi && (
                <QuietButton href={`/models?edit=${encodeURIComponent(refused.modelId)}`}>{t('chat.card.openAi')}</QuietButton>
              )}
            >
              {why && `${isGone ? t('chat.missing.aiGone', { name: asked.displayName || asked.name }) : why.title}. `}{t('agents.new.failed')}
            </Failed>
            <Typography role="status" variant="body2" color="textSecondary">
              {isBusy && (steps.length ? t('agents.new.steps', { steps: formatList(steps) }) : t('agents.new.building'))}
            </Typography>
          </>
        )}
      </Stack>
      <Stack component="section" aria-label={t('agents.new.other')} sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
        <ChoiceRow
          icon={<AddCircleOutlineRounded fontSize="small" />}
          name={t('agents.new.empty')}
          about={empty.isBusy ? t('common.loading') : t('agents.new.empty.about')}
          disabled={empty.isBusy || isBusy}
          onChoose={() => void empty.run(onEmpty)}
        />
        {OTHER_WAYS.map(({ page, Icon }) => (
          <ChoiceRow
            key={page}
            icon={<Icon fontSize="small" />}
            name={t(`agents.new.${page}`)}
            about={t(`agents.new.${page}.about`)}
            disabled={isBusy}
            onChoose={() => onOther(page)}
          />
        ))}
        <ChoiceRow
          icon={<UploadFileRounded fontSize="small" />}
          name={t('agents.new.file')}
          about={t('agents.new.file.about')}
          disabled={isBusy}
          onChoose={() => picker.current?.click()}
        />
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
      <SheetFooter>
        {models?.length === 0
          ? <MainButton type="button" onClick={onConnectAi}>{t('agentEdit.model.connect')}</MainButton>
          : <MainButton type="submit" loading={isBusy} disabled={!text.trim() || !model}>{t('common.create')}</MainButton>}
        {isBusy && <QuietButton onClick={building.stop}>{t('agents.new.stop')}</QuietButton>}
      </SheetFooter>
    </Stack>
  );
}
