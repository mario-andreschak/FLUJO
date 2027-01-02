'use client';

import { Menu, MenuItem, useMediaQuery } from '@mui/material';
import { MenuHeading } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWork, type ShownWork } from '@/frontend/hooks/useShownWork';
import { useTalkWidth, type TalkWidth } from '@/frontend/hooks/useTalkWidth';

const WORK: readonly ShownWork[] = ['answer', 'normal', 'everything'];
const WIDTHS: readonly TalkWidth[] = ['normal', 'wide', 'full'];
/** In a smaller window the talk has all of it already. */
const HAS_ROOM = '(min-width: 900px)';

/** How chats look on this device. It stays open, so the person sees what each choice does. */
export function ViewMenu({ anchor, onClose }: { anchor: HTMLElement; onClose: () => void }) {
  const { t } = useI18n();
  const [shownWork, showWork] = useShownWork();
  const [width, setWidth] = useTalkWidth();
  const hasRoom = useMediaQuery(HAS_ROOM, { noSsr: true });
  return (
    <Menu open anchorEl={anchor} onClose={onClose} slotProps={{ list: { dense: true, 'aria-label': t('chat.head.view') } }}>
      <MenuHeading>{t('settings.shownWork')}</MenuHeading>
      {WORK.map(work => (
        <MenuItem key={work} role="menuitemradio" aria-checked={work === shownWork} selected={work === shownWork} onClick={() => showWork(work)}>
          {t(`settings.shownWork.${work}`)}
        </MenuItem>
      ))}
      {hasRoom && <MenuHeading>{t('chat.head.width')}</MenuHeading>}
      {hasRoom && WIDTHS.map(one => (
        <MenuItem key={one} role="menuitemradio" aria-checked={one === width} selected={one === width} onClick={() => setWidth(one)}>
          {t(`chat.head.width.${one}`)}
        </MenuItem>
      ))}
    </Menu>
  );
}
