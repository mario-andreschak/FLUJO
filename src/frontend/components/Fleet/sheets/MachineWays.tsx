'use client';

import CloudOutlined from '@mui/icons-material/CloudOutlined';
import ContentPasteRounded from '@mui/icons-material/ContentPasteRounded';
import MailOutlineRounded from '@mui/icons-material/MailOutlineRounded';
import { BigChoices } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

const WAYS = [
  { page: 'invite', label: 'machines.add.invite', about: 'machines.add.inviteHelp', Icon: MailOutlineRounded },
  { page: 'paste', label: 'machines.add.paste', about: 'machines.add.pasteHelp', Icon: ContentPasteRounded },
  { page: 'cloud', label: 'machines.add.cloud', about: 'machines.add.cloudHelp', Icon: CloudOutlined },
] as const;

/** The ways to another machine, in the window for adding one and on the page while there is only this one. */
export default function MachineWays({ onChoose }: { onChoose: (page: typeof WAYS[number]['page']) => void }) {
  const { t } = useI18n();
  return (
    <BigChoices
      label={t('machines.page.add')}
      choices={WAYS.map(({ page, label, about, Icon }) => ({ key: page, label: t(label), about: t(about), icon: <Icon />, onChoose: () => onChoose(page) }))}
    />
  );
}
