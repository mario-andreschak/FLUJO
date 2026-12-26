'use client';

import { useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import type { TranslationKey } from '@/frontend/i18n';
import { packageService } from '@/frontend/services/packages';
import type { KeptSettings, SettingPath } from '@/shared/types/package/install';

const WHICH_AI: readonly string[] = ['name', 'provider', 'adapter'];
const WORDS: Readonly<Record<string, TranslationKey>> = {
  trigger: 'packages.install.setting.trigger',
  prompt: 'packages.install.setting.prompt',
  flowId: 'packages.install.setting.flowId',
  modelId: 'packages.install.setting.modelId',
  name: 'packages.install.setting.name',
  displayName: 'packages.install.setting.name',
  folder: 'packages.install.setting.folder',
  serverUrl: 'packages.install.setting.address',
  websocketUrl: 'packages.install.setting.address',
  baseUrl: 'packages.install.setting.address',
  ...Object.fromEntries(['transport', 'command', 'args', 'cwd', 'rootPath', 'http', 'launch', 'source', '_installCommand', '_buildCommand']
    .map(name => [name, 'packages.install.setting.program'] as const)),
};

function KeptPart({ packageName, part }: { packageName: string; part: KeptSettings }) {
  const { t, formatList } = useI18n();
  const wordsOf = useRefusalWords();
  const doing = useDoing();
  const [isTaken, setTaken] = useState(false);
  const [needsKey, setNeedsKey] = useState(false);
  const { type, id, name, changed, unknown, address, canTake } = part;

  const wordOf = ([setting, inner]: SettingPath) => {
    if ((setting === 'env' || setting === 'headers') && inner) return inner;
    if (type === 'model' && WHICH_AI.includes(setting)) return t('packages.install.setting.ai');
    return t(WORDS[setting] ?? 'packages.install.setting.other');
  };
  const names = (paths: SettingPath[]) => formatList([...new Set(paths.map(wordOf))]);
  const take = (whose: 'package' | 'mine') => void doing.run(
    () => packageService.takeChange({ packageName, type, id, whose }).catch((cause) => { throw new Error(wordsOf(cause)); }),
    (answer) => {
      setTaken(whose === 'package');
      setNeedsKey(answer.needsKey);
    },
  );

  return (
    <Box role="listitem">
      <Typography sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>
      <Typography variant="body2" color="textSecondary" role="status" sx={{ overflowWrap: 'anywhere' }}>
        {isTaken
          ? [t('packages.install.kept.taken'), needsKey && t('packages.install.kept.needsKey')].filter(Boolean).join(' ')
          : [
            changed.length > 0 && t('packages.install.kept.changed', { names: names(changed) }),
            unknown.length > 0 && t('packages.install.kept.unknown', { names: names(unknown) }),
            canTake && address && t('packages.install.kept.address', { address }),
          ].filter(Boolean).join(' ')}
      </Typography>
      <Failed reason={doing.failed}>{t('packages.install.kept.failed')}</Failed>
      {canTake && (
        <QuietButton loading={doing.isBusy} onClick={() => take(isTaken ? 'mine' : 'package')} sx={{ alignSelf: 'flex-start' }}>
          {t(isTaken ? 'ui.undo' : 'packages.install.kept.take')}
        </QuietButton>
      )}
    </Box>
  );
}

/** Where the person and the package both changed something, or nobody knows: the person's stays, and the other is one press away. */
export default function KeptChanges({ packageName, kept }: { packageName: string; kept: KeptSettings[] }) {
  const { t } = useI18n();
  return (
    <Box component="section" aria-label={t('packages.install.kept.title')}>
      <Typography component="h3" variant="subtitle1">{t('packages.install.kept.title')}</Typography>
      <Stack spacing={1} role="list">
        {kept.map(part => <KeptPart key={`${part.type}:${part.id}`} packageName={packageName} part={part} />)}
      </Stack>
    </Box>
  );
}
