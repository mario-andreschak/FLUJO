'use client';

import { useState } from 'react';
import { ButtonBase, Stack, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { CutText, Field, MainButton, MoreMenu, PageHead, Sheet, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { localizePersonaFlow } from '@/frontend/utils/personaFlowLabels';
import { copyText } from '@/frontend/utils/copyText';
import { useTimeout } from '@/frontend/hooks/timing';
import { useFocusNext } from '@/frontend/hooks/useFocusNext';
import type { AgentDocument } from './agentDocument';
import { useAgentState } from './useAgentDocument';

const COPIED_MS = 4_000;

/** What somebody types counts when it is finished. Where a text must be there, an empty one keeps the old one. */
function useTyped(value: string, onChange: (value: string) => void, isRequired: boolean) {
  const [typed, setTyped] = useState<string>();
  const keep = () => {
    const text = typed?.trim();
    if (text !== undefined && text !== value && (text || !isRequired)) onChange(text);
    setTyped(undefined);
  };
  return { typed, setTyped, keep };
}

/** A text that turns into a field when somebody chooses it. */
function TextToChange({ value, label, placeholder, isRequired = false, isNew = false, onChange, onAsk, variant }: {
  value: string;
  label: string;
  placeholder?: string;
  isRequired?: boolean;
  /** Of something just made: the person goes on here. */
  isNew?: boolean;
  onChange: (value: string) => void;
  /** Where there is no room to write in this place: opens another one. */
  onAsk?: () => void;
  variant: 'inherit' | 'body2';
}) {
  const isLookOnly = useIsLookOnly();
  const { typed, setTyped, keep } = useTyped(value, onChange, isRequired);
  const [button, focusButton] = useFocusNext(isNew);
  const isName = variant === 'inherit';
  if (typed !== undefined) {
    return (
      <Field
        isLabelHidden
        label={label}
        autoFocus
        size="small"
        multiline={!isName}
        maxRows={6}
        value={typed}
        placeholder={placeholder}
        onFocus={event => event.target.select()}
        onChange={event => setTyped(event.target.value)}
        onBlur={keep}
        onKeyDown={event => {
          const isKept = event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing;
          if (isKept) keep();
          else if (event.key === 'Escape') setTyped(undefined);
          else return;
          event.preventDefault();
          focusButton();
        }}
        sx={{ width: isName ? 'min(360px, 100%)' : 'min(560px, 100%)' }}
      />
    );
  }
  const text = (shown: string) => <CutText lines={2} variant={variant} color={isName ? undefined : 'textSecondary'}>{shown}</CutText>;
  if (isLookOnly) return value && text(value);
  return (
    <ButtonBase ref={button} onClick={onAsk ?? (() => setTyped(value))} title={label} sx={{ font: 'inherit', textAlign: 'left', minWidth: 0, borderRadius: 1, px: 0.75, mx: -0.75, minHeight: 24, '&:hover': { bgcolor: 'action.hover' }, '&:focus-visible': { outlineOffset: -2 } }}>
      {text(value || placeholder || '')}
    </ButtonBase>
  );
}

/** Name and description with room to read and write both. */
function AboutSheet({ open, name, description, onRename, onDescribe, onClose }: {
  open: boolean;
  name: string;
  description: string;
  onRename: (name: string) => void;
  onDescribe: (description: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { typed = name, setTyped, keep } = useTyped(name, onRename, true);
  const close = () => {
    keep();
    onClose();
  };
  return (
    <Sheet open={open} title={t('agentEdit.about')} onClose={close}>
      <Stack spacing={2.5}>
        <Field
          autoFocus
          multiline
          label={t('agentEdit.rename')}
          value={typed}
          onChange={event => setTyped(event.target.value.replace(/\n/g, ' '))}
          onBlur={keep}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            close();
          }}
        />
        <Field multiline minRows={4} label={t('agentEdit.changeDescription')} value={description} onChange={event => onDescribe(event.target.value)} />
      </Stack>
    </Sheet>
  );
}

export default function AgentHead({ work, isNew, ownerName, back, onTry, onSetup, onChangeWithAi, onCheck, onDuplicate, onDelete }: {
  work: AgentDocument;
  /** It was made a moment ago. */
  isNew: boolean;
  /** The agent with memory this one is a part of. */
  ownerName?: string;
  back: { label: string; href?: string; onClick?: () => void };
  onTry: () => void;
  onSetup: () => void;
  onChangeWithAi: () => void;
  onCheck: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const { agent, saving, canUndo, canRedo } = useAgentState(work);
  const shown = ownerName && agent.personaOwnership ? localizePersonaFlow(agent, { id: agent.personaOwnership.personaId, name: ownerName }, t) : agent;
  const [copied, setCopied] = useState<boolean>();
  const [isAboutOpen, setAboutOpen] = useState(false);
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  useTimeout(() => setCopied(undefined), copied === undefined ? null : COPIED_MS);

  const more: MoreMenuItem[] = [
    ...(canUndo ? [{ key: 'undo', label: t('agentEdit.undo'), onSelect: work.undo }] : []),
    ...(canRedo ? [{ key: 'redo', label: t('agentEdit.redo'), onSelect: work.redo }] : []),
    ...(isPhone ? [{ key: 'about', label: t('agentEdit.about'), onSelect: () => setAboutOpen(true) }] : []),
    { key: 'settings', label: t('ui.list.allSettings'), onSelect: onSetup, onlyLooks: true },
    { key: 'change', label: t('agentEdit.changeWithAi'), onSelect: onChangeWithAi },
    { key: 'check', label: t('agentEdit.check'), onSelect: onCheck, onlyLooks: true },
    { key: 'duplicate', label: t('agentEdit.duplicate'), onSelect: onDuplicate },
    { key: 'link', label: t('agentEdit.copyLink'), onSelect: () => void copyText(window.location.href).then(setCopied), onlyLooks: true },
    { key: 'delete', label: t('agentEdit.delete'), onSelect: onDelete },
  ];
  const rename = (name: string) => work.change(current => ({ ...current, name }));
  const describe = (description: string) => work.change(({ description: _old, ...current }) => description ? { ...current, description } : current, 'description');
  const note = copied === undefined ? t(`agentEdit.saving.${saving}`) : t(copied ? 'agentEdit.linkCopied' : 'agentEdit.linkNotCopied');

  return (
    <>
      <PageHead
        back={back}
        title={<TextToChange key={agent.id} variant="inherit" isRequired isNew={isNew} value={shown.name} label={t('agentEdit.rename')} onChange={rename} onAsk={isPhone ? () => setAboutOpen(true) : undefined} />}
        badge={<Typography role="status" variant="body2" color={saving === 'not-saved' ? 'error' : 'textSecondary'} sx={{ flex: '1 1 160px', minWidth: 0 }}>{note}</Typography>}
        description={<TextToChange variant="body2" value={shown.description ?? ''} label={t('agentEdit.changeDescription')} placeholder={t('agentEdit.addDescription')} onChange={describe} />}
        action={(
          <>
            <MainButton onClick={onTry}>{t('agentEdit.tryIt')}</MainButton>
            <MoreMenu label={t('agentEdit.moreFor', { name: agent.name })} items={more} />
          </>
        )}
      />
      {isPhone && <AboutSheet open={isAboutOpen} name={shown.name} description={shown.description ?? ''} onRename={rename} onDescribe={describe} onClose={() => setAboutOpen(false)} />}
    </>
  );
}
