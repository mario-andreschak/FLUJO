'use client';

import Link from 'next/link';
import { Alert, Stack, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { whenText } from '@/frontend/utils/automationText';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { shownServerName } from '@/frontend/utils/shownServerName';
import type { PlaceToFinish } from '@/shared/types/flow/visualGeneration';
import type { Built } from '../create/useBuildAgent';
import { useAgentEditor } from '../steps/editor';

const WHERE = {
  apps: { href: '/mcp', label: 'chat.setup.connectApp' },
  ais: { href: '/models?add=1', label: 'agentEdit.model.connect' },
  automations: { href: '/automation', label: 'agentBuild.built.toAutomations' },
} as const satisfies Partial<Record<PlaceToFinish, { href: string; label: string }>>;

/** What was made besides the agent, and what the person still does by hand. */
export default function BuiltNote({ built, onCheck, onClose }: { built: Built; onCheck: () => void; onClose: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { apps = [] } = useAgentEditor();
  const { automation, isStartMissing, leftToDo, hasProblems } = built;
  if (!automation && !isStartMissing && !leftToDo.length && !hasProblems) return null;
  const left = isStartMissing ? [...leftToDo, { text: t('agentBuild.built.noStart'), place: 'automations' as const }] : leftToDo;
  const names = { agent: () => undefined, automation: () => undefined, app: (name: string) => shownServerName(apps, name) };
  return (
    <Alert severity={left.length || hasProblems ? 'warning' : 'success'} onClose={onClose} sx={{ mt: 1.5 }}>
      <Stack component="ul" spacing={0.5} sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {automation && (
          <li>
            {t('agentBuild.built.starts', { when: whenText(automation.trigger, i18n, names) })}{' '}
            <QuietButton size="small" component={Link} href={magicLinkPath({ kind: 'automation', id: automation.id })}>{t('agentEdit.automation.open')}</QuietButton>
          </li>
        )}
        {left.length > 0 && <Typography component="li" variant="body2" sx={{ fontWeight: 600 }}>{t('agentBuild.built.left')}</Typography>}
        {left.map(({ text, place }) => (
          <li key={text}>
            {text}{' '}
            {place !== 'steps' && <QuietButton size="small" component={Link} href={WHERE[place].href}>{t(WHERE[place].label)}</QuietButton>}
          </li>
        ))}
        {hasProblems && <li>{t('agentBuild.built.problems')}{' '}<QuietButton size="small" onClick={onCheck}>{t('agentEdit.check')}</QuietButton></li>}
      </Stack>
    </Alert>
  );
}
