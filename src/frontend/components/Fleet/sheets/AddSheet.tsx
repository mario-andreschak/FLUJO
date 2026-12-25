'use client';

import { useEffect, useState } from 'react';
import { Box, Stack } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import CloudOutlined from '@mui/icons-material/CloudOutlined';
import ContentPasteRounded from '@mui/icons-material/ContentPasteRounded';
import MailOutlineRounded from '@mui/icons-material/MailOutlineRounded';
import { ItemRow, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetProviderAccountView } from '@/shared/types/fleet';
import { FLEET_API } from '../api';
import { BUILDING_PREFIX } from '../creations';
import type { PageParts } from '../page/pageParts';
import type { AddPage, MachinesAddress, Opened } from '../page/useMachinesAddress';
import type { useMachinesInfo } from '../useMachinesInfo';
import AgentPart from './AgentPart';
import CloudPart from './CloudPart';
import InvitePart from './InvitePart';
import PastePart, { CompareWords, type LinkedMachine } from './PastePart';

const TITLES: Record<AddPage, TranslationKey> = {
  choose: 'machines.page.add',
  invite: 'machines.add.invite',
  paste: 'machines.add.paste',
  cloud: 'machines.add.cloud',
  agent: 'fleet.outside.connect',
};
const WAYS = [
  { page: 'invite', about: 'machines.add.inviteHelp', Icon: MailOutlineRounded },
  { page: 'paste', about: 'machines.add.pasteHelp', Icon: ContentPasteRounded },
  { page: 'cloud', about: 'machines.add.cloudHelp', Icon: CloudOutlined },
] as const;

function Ways({ onChoose }: { onChoose: (page: AddPage) => void }) {
  const { t } = useI18n();
  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
      {WAYS.map(({ page, about, Icon }) => (
        <li key={page}><ItemRow roomy leading={<Icon fontSize="small" />} primary={t(TITLES[page])} secondary={t(about)} onSelect={() => onChoose(page)} /></li>
      ))}
    </Box>
  );
}

/** Another machine for the list: one that is there already, or a new one in the cloud. */
export default function AddSheet({ address, page, accounts, building, onAgentConnected }: {
  address: MachinesAddress;
  page: PageParts;
  accounts: readonly FleetProviderAccountView[];
  building: ReturnType<typeof useMachinesInfo>;
  onAgentConnected: (agent: A2APeerView) => void;
}) {
  const { t } = useI18n();
  const { addPage, add } = address;
  const [uncompared, setUncompared] = useState<LinkedMachine | null>(null);
  const { subscribe, say, refresh, actions } = page;
  const isAdding = useLatest(addPage !== undefined);
  /** Who closed the window meanwhile finds what is new in the list. */
  const open = (opened: Opened, part?: string) => { if (isAdding.current) page.open(opened, part); };

  const show = ({ machineId, name }: LinkedMachine) => {
    setUncompared(null);
    say(t('machines.linked', { name }));
    void refresh();
    open({ kind: 'machine', id: machineId });
  };
  const unlink = async ({ machineId, name }: LinkedMachine) => {
    const result = await actions.run('unlink', FLEET_API.link(machineId), { method: 'DELETE' });
    setUncompared(null);
    say(result.ok ? t('machines.unlinked', { name }) : result.problem.message);
    void refresh();
    address.closeAdd();
  };

  const isInvited = useLatest((machineId: string) => {
    void refresh();
    open({ kind: 'machine', id: machineId });
  });
  useEffect(() => {
    if (addPage !== 'invite') return undefined;
    return subscribe((event) => { if (event.kind === 'machine.linked' && event.machineId) isInvited.current(event.machineId); });
  }, [addPage, isInvited, subscribe]);

  const part = () => {
    if (uncompared) return <CompareWords linked={uncompared} onMatch={() => show(uncompared)} onUnlink={() => { void unlink(uncompared); }} />;
    switch (addPage) {
      case 'invite': return <InvitePart actions={actions} onOpenReach={() => open({ kind: 'machine', id: page.thisMachine.machineId }, 'reach')} />;
      case 'paste': return <PastePart actions={actions} onLinked={(linked) => { if (linked.words) setUncompared(linked); else show(linked); }} />;
      case 'cloud': return (
        <CloudPart
          accounts={accounts}
          page={page}
          building={building}
          onAccountsChanged={refresh}
          onStarted={(creationId) => open({ kind: 'machine', id: `${BUILDING_PREFIX}${creationId}` })}
        />
      );
      case 'agent': return <AgentPart onConnected={(agent) => { onAgentConnected(agent); open({ kind: 'outside', id: agent.id }); }} />;
      default: return <Ways onChoose={add} />;
    }
  };
  return (
    <Sheet open={Boolean(addPage)} title={t(TITLES[addPage ?? 'choose'])} onClose={() => { if (uncompared) show(uncompared); else address.closeAdd(); }}>
      <Stack spacing={1.5}>
        {addPage && addPage !== 'choose' && addPage !== 'agent' && !uncompared && (
          <div><QuietButton size="small" sx={{ ml: -1 }} startIcon={<ArrowBackRounded />} onClick={() => add('choose')}>{t('ui.back')}</QuietButton></div>
        )}
        {part()}
      </Stack>
    </Sheet>
  );
}
