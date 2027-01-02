'use client';

import { useId, useState, type ReactNode } from 'react';
import { Divider, IconButton, ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';
import BorderBottomRounded from '@mui/icons-material/BorderBottomRounded';
import BorderLeftRounded from '@mui/icons-material/BorderLeftRounded';
import BorderRightRounded from '@mui/icons-material/BorderRightRounded';
import BorderTopRounded from '@mui/icons-material/BorderTopRounded';
import ChatBubbleOutlineRounded from '@mui/icons-material/ChatBubbleOutlineRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import ForwardToInboxRounded from '@mui/icons-material/ForwardToInboxRounded';
import FullscreenExitRounded from '@mui/icons-material/FullscreenExitRounded';
import FullscreenRounded from '@mui/icons-material/FullscreenRounded';
import LayersClearOutlined from '@mui/icons-material/LayersClearOutlined';
import LogoutRounded from '@mui/icons-material/LogoutRounded';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import NotesRounded from '@mui/icons-material/NotesRounded';
import PictureInPictureAltOutlined from '@mui/icons-material/PictureInPictureAltOutlined';
import SpaceDashboardOutlined from '@mui/icons-material/SpaceDashboardOutlined';
import { useMay } from '@/frontend/access/rights';
import { NEW_CHAT } from '@/frontend/chat/store';
import { useChatActions } from '@/frontend/chat/store/react';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { MenuHeading } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { useOpenChat } from '@/frontend/hooks/useOpenChat';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { askAgain, nameOfTool } from './asking';
import { askForChat, putOnDashboard, takeOffDashboard, takeOut } from './giving';
import { startTool } from './opening';
import { closeByHand, foldOnPhone, isSide, neighboursOf, putBeside, putInTalk, shift } from './sides';
import { useAppViews } from './useAppViews';
import { useChatOfView } from './useChatOfView';
import { useToolsOf } from './useToolsOf';
import { useViewName } from './useViewName';
import { appViews, changeView, reloadView, SIDES, type AppView, type Side } from './views';
import { putInWindow } from './windowPlace';

/** Something that can be chosen for a view. */
export interface Way {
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

const NONE: readonly MCPToolResponse[] = [];

/**
 * Everything a person can do with a view, wherever it stands: what can be pulled can be chosen here too. An open menu keeps
 * its entries and its place, also while the view below it grows, so that nothing moves away under the pointer.
 */
export function ViewMenu({ view, ways = [] }: {
  view: AppView;
  /** What only its place offers. */
  ways?: readonly Way[];
}) {
  const { t } = useI18n();
  const id = useId();
  const isPhone = useIsSmallWindow();
  const name = useViewName()(view);
  const label = t('views.more', { view: name });
  const [isOpen, setIsOpen] = useState(false);
  const { chatId, spot, result } = view;
  const chats = useChatActions();
  const openChat = useOpenChat();
  const mayWrite = useMay('edit');
  const chatNow = useChatOfView(spot === 'window' && isPhone || spot === 'dashboard' ? chatId : undefined);
  /** In the talk it shows one answer of that chat. */
  const { value: toolsNow = NONE } = useToolsOf(mayWrite && spot !== 'talk' ? view : undefined);
  const [{ chat, tools, place }, setOpenedWith] = useState({ chat: chatNow, tools: toolsNow, place: { top: 0, left: 0 } });
  const neighbours = useAppViews(({ views }) => isSide(spot) || spot === 'window' || spot === 'dashboard' ? neighboursOf(views, view) : []);
  const at = isSide(spot) || spot === 'dashboard' ? neighbours.findIndex(other => other.id === view.id) : -1;
  /** The person goes along to the chat of the view. */
  const goTo = (put: Promise<void>) => {
    void put;
    if (chatId !== undefined && chatId !== appViews.getState().chatOnPage) openChat(chatId === NEW_CHAT ? undefined : chatId);
  };
  const sides: Way[] = SIDES.map(side => ({
    key: side, label: t(`views.place.${side}`), icon: sideIcons[side], isHere: spot === side, onSelect: () => goTo(putBeside(view.id, { side })),
  }));
  const beside: Way = {
    key: 'beside', label: t('views.place.beside'), icon: sideIcons.right, isHere: isSide(spot), onSelect: () => goTo(putBeside(view.id)),
  };
  const besideOne: Way = {
    key: 'beside', label: t('views.place.besideOne'), icon: sideIcons.right, isHere: false, onSelect: () => askForChat(view.id, true),
  };
  const places: Way[] = [
    ...(result && result.chatId === chatId
      ? [{ key: 'talk', label: t('views.place.talk'), icon: <NotesRounded />, isHere: spot === 'talk', onSelect: () => goTo(putInTalk(view.id)) }]
      : []),
    ...(chatId === undefined ? mayWrite ? [besideOne] : [] : isPhone ? [beside] : sides),
    ...(isPhone ? [] : [{
      key: 'window', label: t('views.place.window'), icon: <PictureInPictureAltOutlined />, isHere: spot === 'window', onSelect: () => void putInWindow(view.id),
    }]),
    {
      key: 'dashboard', label: t('views.place.dashboard'), icon: <SpaceDashboardOutlined />, isHere: spot === 'dashboard',
      onSelect: () => void putOnDashboard(chats, view.id, name),
    },
  ];
  const shows: Way[] = tools.map(tool => ({
    key: `tool ${tool.name}`, label: nameOfTool(tool), icon: <ActionIcon.Run />, onSelect: () => startTool(view, tool),
  }));
  const isWhole = isPhone && (isSide(spot) || spot === 'window');
  const ofChat: Way[] = !mayWrite || spot === 'page' ? [] : [
    ...(chat !== undefined
      ? [{ key: 'chat', label: t('views.chat', { chat }), icon: <ChatBubbleOutlineRounded />, onSelect: () => goTo(Promise.resolve(foldOnPhone())) }]
      : []),
    { key: 'give', label: t(chatId === undefined ? 'views.giveFirst' : 'views.give'), icon: <ForwardToInboxRounded />, onSelect: () => askForChat(view.id) },
    ...(chatId === undefined ? [] : [{ key: 'take', label: t('views.take'), icon: <LogoutRounded />, onSelect: () => void takeOut(chats, view.id, name) }]),
  ];
  const close = (ids: readonly string[]) => {
    if (spot === 'dashboard') takeOffDashboard(chats, ids, name);
    else ids.forEach(one => void closeByHand(one));
  };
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
    ...ways,
    { key: 'reload', label: t('views.reload'), icon: <ActionIcon.Restart />, onSelect: () => view.ask ? void askAgain(view.id) : reloadView(view.id) },
    { key: 'close', label: t(spot === 'dashboard' ? 'views.dashboard.remove' : 'views.close'), icon: <CloseRounded />, onSelect: () => close([view.id]) },
    ...(neighbours.length > 1
      ? [{ key: 'close-all', label: t('views.closeAll'), icon: <LayersClearOutlined />, onSelect: () => close(neighbours.map(other => other.id)) }]
      : []),
  ];
  const entry = ({ key, label: words, icon, onSelect, isHere }: Way) => (
    <MenuItem
      key={key}
      role={isHere === undefined ? undefined : 'menuitemradio'}
      aria-checked={isHere}
      selected={isHere}
      onClick={() => {
        setIsOpen(false);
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
        onClick={({ currentTarget }) => {
          const { bottom: top, left } = currentTarget.getBoundingClientRect();
          setOpenedWith({ chat: chatNow, tools: toolsNow, place: { top, left } });
          setIsOpen(true);
        }}
      >
        <MoreHorizRounded fontSize="small" />
      </IconButton>
      <Menu
        id={id}
        anchorReference="anchorPosition"
        anchorPosition={place}
        open={isOpen}
        onClose={() => setIsOpen(false)}
        slotProps={{ list: { dense: !isPhone, 'aria-label': label } }}
      >
        {places.length > 0 && <MenuHeading>{t('views.where')}</MenuHeading>}
        {places.map(entry)}
        {places.length > 0 && <Divider />}
        {shows.length > 0 && <MenuHeading>{t('views.choose.shows')}</MenuHeading>}
        {shows.map(entry)}
        {shows.length > 0 && <Divider />}
        {ofChat.map(entry)}
        {ofChat.length > 0 && <Divider />}
        {actions.map(entry)}
      </Menu>
    </>
  );
}
