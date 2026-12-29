'use client';

import { Alert, Stack, Typography } from '@mui/material';
import { Fold, MainButton, QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import type { InstallSummary } from '@/frontend/services/packages';
import { toldReason } from '@/frontend/utils/request';
import type { InstallStep, InstallStepStatus } from '@/shared/types/package/install';
import KeptAgents from './KeptAgents';
import KeptChanges from './KeptChanges';

const STATUS: Record<InstallStepStatus, TranslationKey> = {
  ok: 'packages.install.status.ok',
  created: 'packages.install.status.created',
  updated: 'packages.install.status.updated',
  adopted: 'packages.install.status.adopted',
  skipped: 'packages.install.status.skipped',
  disabled: 'packages.install.status.disabled',
  'needs-key': 'packages.install.status.needsKey',
  failed: 'packages.install.status.failed',
};
const NOTES = { 'app-is-off': 'packages.install.appIsOff', 'old-app-stays': 'packages.install.oldAppStays', 'automation-off': 'packages.install.automationOff', 'address-gone': 'apps.install.gone', 'only-there': 'packages.install.onlyThere' } as const;
const WENT_WRONG: readonly InstallStepStatus[] = ['skipped', 'failed'];
const NEEDS_A_LOOK: readonly InstallStepStatus[] = ['skipped', 'disabled', 'needs-key', 'failed'];

function Steps({ steps }: { steps: InstallStep[] }) {
  const { t, formatList } = useI18n();
  const about = ({ note, needs, detail, refusal, status, entityType }: InstallStep) => {
    const says = note ? t(NOTES[note])
      : needs ? t(entityType === 'model' ? 'packages.install.aiNeedsKey' : 'packages.install.needsKeyHelp', { names: formatList(needs) })
        : toldReason(refusal);
    const words = !toldReason(refusal) && WENT_WRONG.includes(status) ? detail : undefined;
    return words ? <Reason says={says}>{words}</Reason> : says;
  };
  return steps.map(step => (
    <div key={`${step.order}:${step.name}`}>
      <Typography sx={{ overflowWrap: 'anywhere' }}>{step.name} · {t(STATUS[step.status])}</Typography>
      <Typography component="div" variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{about(step)}</Typography>
      {step.entityType === 'server' && step.id && NEEDS_A_LOOK.includes(step.status) && (
        <QuietButton size="small" sx={{ ml: -1 }} href={magicLinkPath({ kind: 'mcp-server', id: step.id })} aria-label={t('chat.messages.showAppNamed', { name: step.name })}>
          {t('chat.messages.showApp')}
        </QuietButton>
      )}
    </div>
  ));
}

/** What an installation did, first what a person should look at. */
export default function InstallResult({ result, name, onShow, onAgain, onClose }: {
  result: InstallSummary;
  name: string;
  onShow: (agentId: string) => void;
  onAgain: () => void;
  onClose: () => void;
}) {
  const { t, formatList } = useI18n();
  const steps = result.steps ?? [];
  const open = steps.filter(({ status }) => NEEDS_A_LOOK.includes(status));
  const agent = [...result.created, ...result.updated].find(({ type, id }) => type === 'flow' && id);
  return (
    <Stack spacing={2}>
      {result.ok
        ? <Alert severity={open.length > 0 ? 'warning' : 'success'}>{t(open.length > 0 ? 'packages.install.partial' : 'packages.install.success', { name })}</Alert>
        : <Alert severity="error"><Reason says={t('packages.install.failed')}>{result.errors.join('\n')}</Reason></Alert>}
      <Steps steps={open} />
      {result.package && result.kept && <KeptChanges packageName={result.package.name} kept={result.kept} />}
      {result.agents && <KeptAgents agents={result.agents} />}
      {result.missingGlobals.length > 0 && <Alert severity="warning">{t('packages.install.missingGlobals', { names: formatList(result.missingGlobals) })}</Alert>}
      {steps.length > open.length && <Fold title={t('packages.install.stepsTitle')}><Stack spacing={1}><Steps steps={steps.filter(step => !open.includes(step))} /></Stack></Fold>}
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }}>
        {result.ok
          ? agent?.id && <MainButton onClick={() => onShow(agent.id!)}>{t('agents.new.show')}</MainButton>
          : <MainButton onClick={onAgain}>{t('ui.tryAgain')}</MainButton>}
        <QuietButton onClick={onClose}>{t('ui.close')}</QuietButton>
      </Stack>
    </Stack>
  );
}
