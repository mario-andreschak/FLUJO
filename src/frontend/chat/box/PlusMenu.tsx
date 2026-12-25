'use client';

import { useState, type ChangeEvent, type ReactNode } from 'react';
import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import AddRounded from '@mui/icons-material/AddRounded';
import AlternateEmailRounded from '@mui/icons-material/AlternateEmailRounded';
import AttachFileRounded from '@mui/icons-material/AttachFileRounded';
import FlagOutlined from '@mui/icons-material/FlagOutlined';
import FolderOpenRounded from '@mui/icons-material/FolderOpenRounded';
import ForumOutlined from '@mui/icons-material/ForumOutlined';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import ImageOutlined from '@mui/icons-material/ImageOutlined';
import ScreenshotMonitorOutlined from '@mui/icons-material/ScreenshotMonitorOutlined';
import ShieldOutlined from '@mui/icons-material/ShieldOutlined';
import TerminalRounded from '@mui/icons-material/TerminalRounded';
import { Divider, IconButton, ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { TranslationKey } from '@/frontend/i18n';
import { canTakeScreenPicture, takeScreenPicture } from './givenFiles';
import styles from './MessageBox.module.css';

export type Beginning = '/goal ' | '/ultrateam ' | 'ultracode ' | '@' | '/';

interface Entry {
  icon: ReactNode;
  name: TranslationKey;
  /** Begins a group. */
  isApart?: boolean;
  act: () => void;
}

interface PlusMenuProps {
  onFiles: (files: File[]) => void;
  /** Puts the beginning of something into the text, and the person goes on typing. */
  onBegin: (beginning: Beginning) => void;
  onFolder: () => void;
  onLevel: () => void;
  /** Several answer here: there is no work for one alone, and everybody has a level of their own. */
  isMeeting: boolean;
  /** Lets several answer. Missing where that is decided already. */
  onMeeting?: () => void;
  onClosed: () => void;
}

export function PlusMenu({ onFiles, onBegin, onFolder, onLevel, isMeeting, onMeeting, onClosed }: PlusMenuProps) {
  const { t } = useI18n();
  const giveFiles = useLatest(onFiles);
  const [button, setButton] = useState<HTMLElement | null>(null);
  const [isNarrow, setNarrow] = useState(false);
  const [anyFiles, setAnyFiles] = useState<HTMLInputElement | null>(null);
  const [pictures, setPictures] = useState<HTMLInputElement | null>(null);

  const close = () => {
    setButton(null);
    onClosed();
  };
  const take = ({ currentTarget }: ChangeEvent<HTMLInputElement>) => {
    onFiles([...currentTarget.files ?? []]);
    currentTarget.value = '';
  };

  const entries: Entry[] = [
    { icon: <AttachFileRounded fontSize="small" />, name: 'chat.box.addFiles', act: () => anyFiles?.click() },
    { icon: <ImageOutlined fontSize="small" />, name: 'chat.box.addPictures', act: () => pictures?.click() },
    ...(canTakeScreenPicture() ? [{
      icon: <ScreenshotMonitorOutlined fontSize="small" />,
      name: 'chat.box.addScreenPicture' as const,
      act: () => void takeScreenPicture(t('chat.box.screenPicture')).then(picture => { if (picture) giveFiles.current([picture]); }),
    }] : []),
    { icon: <AlternateEmailRounded fontSize="small" />, name: 'chat.box.addMention', act: () => onBegin('@') },
    ...(onMeeting ? [
      { icon: <ForumOutlined fontSize="small" />, name: 'chat.meeting.title' as const, isApart: true, act: onMeeting },
    ] : []),
    ...(isMeeting ? [] : [
      { icon: <FlagOutlined fontSize="small" />, name: 'chat.box.addGoal' as const, isApart: !onMeeting, act: () => onBegin('/goal ') },
      { icon: <GroupsOutlined fontSize="small" />, name: 'chat.box.addTeam' as const, act: () => onBegin('/ultrateam ') },
      { icon: <AccountTreeOutlined fontSize="small" />, name: 'chat.box.addWorkflow' as const, act: () => onBegin('ultracode ') },
    ]),
    { icon: <TerminalRounded fontSize="small" />, name: 'chat.box.allCommands', act: () => onBegin('/') },
    ...(isNarrow ? [
      { icon: <FolderOpenRounded fontSize="small" />, name: 'chat.box.folder' as const, isApart: true, act: onFolder },
      ...(isMeeting ? [] : [{ icon: <ShieldOutlined fontSize="small" />, name: 'chat.setup.level' as const, act: onLevel }]),
    ] : []),
  ];

  return (
    <>
      <IconButton
        className={styles.icon}
        aria-label={t('chat.box.add')}
        title={t('chat.box.add')}
        aria-haspopup="menu"
        aria-expanded={button !== null}
        onClick={({ currentTarget }) => {
          setNarrow(currentTarget.parentElement!.querySelector(`.${styles.onlyWide}`)?.clientWidth === 0);
          setButton(currentTarget);
        }}
      >
        <AddRounded />
      </IconButton>
      <input ref={setAnyFiles} type="file" multiple hidden onChange={take} />
      <input ref={setPictures} type="file" multiple hidden accept="image/*" onChange={take} />
      <Menu
        open={button !== null}
        anchorEl={button}
        onClose={close}
        anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transitionDuration={0}
        disableRestoreFocus
      >
        {entries.flatMap(({ icon, name, isApart, act }) => [
          ...(isApart ? [<Divider key={`before ${name}`} />] : []),
          <MenuItem key={name} onClick={() => { close(); act(); }}>
            <ListItemIcon>{icon}</ListItemIcon>
            <ListItemText>{t(name)}</ListItemText>
          </MenuItem>,
        ])}
      </Menu>
    </>
  );
}
