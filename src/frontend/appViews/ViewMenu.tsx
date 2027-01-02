'use client';

import { useId, useState, type ReactNode } from 'react';
import { Divider, IconButton, ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';
import BorderBottomRounded from '@mui/icons-material/BorderBottomRounded';
import BorderLeftRounded from '@mui/icons-material/BorderLeftRounded';
import BorderRightRounded from '@mui/icons-material/BorderRightRounded';
import BorderTopRounded from '@mui/icons-material/BorderTopRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import FullscreenExitRounded from '@mui/icons-material/FullscreenExitRounded';
import FullscreenRounded from '@mui/icons-material/FullscreenRounded';
import LayersClearOutlined from '@mui/icons-material/LayersClearOutlined';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import NotesRounded from '@mui/icons-material/NotesRounded';
import PictureInPictureAltOutlined from '@mui/icons-material/PictureInPictureAltOutlined';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { MenuHeading } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { closeByHand, isSide, neighboursOf, putBeside, putInTalk, shift } from './sides';
import { useAppViews } from './useAppViews';
import { useViewName } from './useViewName';
import { changeView, reloadView, SIDES, type AppView, type Side } from './views';
import { putInWindow } from './windows';

interface Way {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  /** It stands there now. Nothing for what is no place. */
  isHere?: boolean;
}

const sideIcons: Record<Side, ReactNode> = {
  left: <BorderLeftRounded />, right: <BorderRightRounded />, top: <BorderTopRounded />, bottom: <BorderBottomRounded />,
};

/** Everything a person can do with a view, wherever it stands: what can be pulled can be chosen here too. */
export function ViewMenu({ view }: { view: AppView }) {
  const { t } = useI18n();
  const id = useId();
  const isPhone = useIsSmallWindow();
  const label = t('views.more', { view: useViewName()(view) });
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const isOpen = anchor !== null;
  const { chatId, spot, result } = view;
  const neighbours = useAppViews(({ views }) => isSide(spot) || spot === 'window' ? neighboursOf(views, view) : []);
  const at = isSide(spot) ? neighbours.findIndex(other => other.id === view.id) : -1;
  const sides: Way[] = SIDES.map(side => ({
    key: side, label: t(`views.place.${side}`), icon: sideIcons[side], isHere: spot === side, onSelect: () => void putBeside(view.id, { side }),
  }));
  const beside: Way = {
    key: 'beside', label: t('views.place.beside'), icon: sideIcons.right, isHere: isSide(spot), onSelect: () => void putBeside(view.id),
  };
  const places: Way[] = [
    ...(result ? [{ key: 'talk', label: t('views.place.talk'), icon: <NotesRounded />, isHere: spot === 'talk', onSelect: () => void putInTalk(view.id) }] : []),
    ...(chatId === undefined ? [] : isPhone ? [beside] : sides),
    ...(isPhone ? [] : [{
      key: 'window', label: t('views.place.window'), icon: <PictureInPictureAltOutlined />, isHere: spot === 'window', onSelect: () => void putInWindow(view.id),
    }]),
  ];
  const isWhole = isPhone && (isSide(spot) || spot === 'window');
  const actions: Way[] = [
    ...(isWhole ? [] : [{
      key: 'large', label: t(view.isLarge ? 'views.small' : 'views.large'),
      icon: view.isLarge ? <FullscreenExitRounded /> : <FullscreenRounded />,
      onSelect: () => changeView(view.id, { isLarge: !view.isLarge }),
    }]),
    ...(at > 0 ? [{ key: 'forward', label: t('views.forward'), icon: <ArrowBackRounded />, onSelect: () => shift(view.id, -1) }] : []),
    ...(at >= 0 && at < neighbours.length - 1
      ? [{ key: 'backward', label: t('views.backward'), icon: <ArrowForwardRounded />, onSelect: () => shift(view.id, 1) }]
      : []),
    { key: 'reload', label: t('views.reload'), icon: <ActionIcon.Restart />, onSelect: () => reloadView(view.id) },
    { key: 'close', label: t('views.close'), icon: <CloseRounded />, onSelect: () => void closeByHand(view.id) },
    ...(neighbours.length > 1
      ? [{ key: 'close-all', label: t('views.closeAll'), icon: <LayersClearOutlined />, onSelect: () => neighbours.forEach(other => void closeByHand(other.id)) }]
      : []),
  ];
  const entry = ({ key, label: words, icon, onSelect, isHere }: Way) => (
    <MenuItem
      key={key}
      role={isHere === undefined ? undefined : 'menuitemradio'}
      aria-checked={isHere}
      selected={isHere}
      onClick={() => {
        setAnchor(null);
        if (!isHere) onSelect();
      }}
    >
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText>{words}</ListItemText>
    </MenuItem>
  );
  return (
    <>
      <IconButton
        size="small"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        onClick={event => setAnchor(event.currentTarget)}
      >
        <MoreHorizRounded fontSize="small" />
      </IconButton>
      <Menu id={id} anchorEl={anchor} open={isOpen} onClose={() => setAnchor(null)} slotProps={{ list: { dense: !isPhone, 'aria-label': label } }}>
        {places.length > 0 && <MenuHeading>{t('views.where')}</MenuHeading>}
        {places.map(entry)}
        {places.length > 0 && <Divider />}
        {actions.map(entry)}
      </Menu>
    </>
  );
}
