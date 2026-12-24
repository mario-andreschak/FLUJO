'use client';

import { useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import CopyDialog from '@/frontend/components/Fleet/CopyDialog';
import { useFleetAction } from '@/frontend/components/Fleet/useFleetAction';
import { useFleetOverview } from '@/frontend/components/Fleet/useFleetOverview';
import PackageWizard from '@/frontend/components/Packages/PackageWizard';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import CopyToTeamButton from '@/frontend/components/shared/CopyToTeamButton';
import { ItemRow, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineView } from '@/shared/types/fleet';
import { flowApiName } from '@/shared/types/flow/apiName';
import { useAgentEditor } from '../steps/editor';

/** Giving the agent to other people, other machines and other programs. */
export default function ShareTab() {
  const { t } = useI18n();
  const { agent, save } = useAgentEditor();
  const [isPacking, setPacking] = useState(false);
  const [copied, setCopied] = useState(false);
  const programName = `flow-${flowApiName(agent)}`;
  return (
    <Stack spacing={4} sx={{ maxWidth: 720 }}>
      <Section title={t('agentEdit.share.package')} description={t('agentEdit.share.package.about')}>
        <QuietButton onClick={() => void save().then(() => setPacking(true))} sx={{ ml: -1.5 }}>{t('agentEdit.share.package.do')}</QuietButton>
      </Section>
      <Machines agentId={agent.id} />
      <Section title={t('agentEdit.share.programs')} description={t('agentEdit.share.programs.about')}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Typography component="code" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere', minWidth: 0 }}>{programName}</Typography>
          <QuietButton onClick={() => void copyText(programName).then(setCopied)}>{t(copied ? 'agentEdit.share.copied' : 'agentEdit.share.copy')}</QuietButton>
        </Box>
        <Typography variant="body2" color="textSecondary">{t('agentEdit.share.programs.who')}</Typography>
        <QuietButton href="/settings" sx={{ ml: -1.5 }}>{t('agentEdit.share.programs.settings')}</QuietButton>
      </Section>
      {isPacking && <PackageWizard open flowIds={[agent.id]} onClose={() => setPacking(false)} />}
    </Stack>
  );
}

function Machines({ agentId }: { agentId: string }) {
  const { t } = useI18n();
  const { agent } = useAgentEditor();
  const { overview } = useFleetOverview();
  const actions = useFleetAction();
  const [machine, setMachine] = useState<FleetMachineView>();
  const [note, setNote] = useState('');
  const others = overview?.machines.filter(({ isThis }) => !isThis) ?? [];
  return (
    <Section title={t('agentEdit.share.machines')} description={t(others.length ? 'agentEdit.share.machines.about' : 'agentEdit.share.machines.none')} action={<CopyToTeamButton kind="flow" itemId={agentId} itemName={agent.name} />}>
      {others.map(item => (
        <ItemRow key={item.machineId} primary={item.name} trailing={<QuietButton size="small" onClick={() => setMachine(item)}>{t('agentEdit.share.machines.copy')}</QuietButton>} />
      ))}
      {others.length === 0 && <QuietButton href="/fleet" sx={{ ml: -1.5 }}>{t('agentEdit.share.machines.add')}</QuietButton>}
      <Typography role="status" variant="body2" color="textSecondary">{note}</Typography>
      {machine && <CopyDialog machine={machine} actions={actions} initial={[{ kind: 'flow', id: agentId }]} onClose={() => setMachine(undefined)} onCopied={setNote} />}
    </Section>
  );
}
