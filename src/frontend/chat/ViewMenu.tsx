'use client';

import { Menu, MenuItem } from '@mui/material';
import { MenuHeading } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWork, type ShownWork } from '@/frontend/hooks/useShownWork';

const WORK: readonly ShownWork[] = ['answer', 'normal', 'everything'];

/** How chats look on this device. It stays open, so the person sees what each choice does. */
export function ViewMenu({ anchor, onClose }: { anchor: HTMLElement; onClose: () => void }) {
  const { t } = useI18n();
  const [shownWork, showWork] = useShownWork();
  return (
    <Menu open anchorEl={anchor} onClose={onClose} slotProps={{ list: { dense: true, 'aria-label': t('chat.head.view') } }}>
      <MenuHeading>{t('settings.shownWork')}</MenuHeading>
      {WORK.map(work => (
        <MenuItem key={work} role="menuitemradio" aria-checked={work === shownWork} selected={work === shownWork} onClick={() => showWork(work)}>
          {t(`settings.shownWork.${work}`)}
        </MenuItem>
      ))}
    </Menu>
  );
}
