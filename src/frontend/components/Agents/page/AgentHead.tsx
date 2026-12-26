'use client';

import { useState } from 'react';
import { ButtonBase, TextField, Typography } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { CutText, MainButton, MoreMenu, PageHead, QuietButton, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { useTimeout } from '@/frontend/hooks/timing';
import type { AgentDocument } from './agentDocument';
import { useAgentState } from './useAgentDocument';

const COPIED_MS = 4_000;

/** A text that turns into a field when somebody chooses it. An empty name keeps the old one. */
function TextToChange({ value, label, placeholder, isRequired = false, onChange, variant }: {
  value: string;
  label: string;
  placeholder?: string;
  isRequired?: boolean;
  onChange: (value: string) => void;
  variant: 'h3' | 'body2';
}) {
  const isLookOnly = useIsLookOnly();
  const [typed, setTyped] = useState<string>();
  const isName = variant === 'h3';
  const keep = () => {
    const text = typed?.trim();
    if (text !== undefined && text !== value && (text || !isRequired)) onChange(text);
    setTyped(undefined);
  };
  if (typed !== undefined) {
    return (
      <TextField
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
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) keep();
          if (event.key === 'Escape') setTyped(undefined);
        }}
        slotProps={{ htmlInput: { 'aria-label': label } }}
        sx={{ width: isName ? 'min(360px, 100%)' : 'min(560px, 100%)' }}
      />
    );
  }
  const text = (shown: string) => <CutText lines={2} variant={variant} color={isName ? undefined : 'textSecondary'}>{shown}</CutText>;
  if (isLookOnly) return value && text(value);
  return (
    <ButtonBase onClick={() => setTyped(value)} title={label} sx={{ font: 'inherit', textAlign: 'left', minWidth: 0, borderRadius: 1, px: 0.75, mx: -0.75, minHeight: 24, '&:hover': { bgcolor: 'action.hover' } }}>
      {text(value || placeholder || '')}
    </ButtonBase>
  );
}

export default function AgentHead({ work, back, onTry, onChangeWithAi, onCheck, onDuplicate, onDelete }: {
  work: AgentDocument;
  back: { label: string; href?: string; onClick?: () => void };
  onTry: () => void;
  onChangeWithAi: () => void;
  onCheck: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const { agent, saving, canUndo, canRedo } = useAgentState(work);
  const [copied, setCopied] = useState<boolean>();
  useTimeout(() => setCopied(undefined), copied === undefined ? null : COPIED_MS);

  const more: MoreMenuItem[] = [
    ...(canUndo ? [{ key: 'undo', label: t('agentEdit.undo'), onSelect: work.undo }] : []),
    ...(canRedo ? [{ key: 'redo', label: t('agentEdit.redo'), onSelect: work.redo }] : []),
    { key: 'change', label: t('agentEdit.changeWithAi'), onSelect: onChangeWithAi },
    { key: 'check', label: t('agentEdit.check'), onSelect: onCheck, onlyLooks: true },
    { key: 'duplicate', label: t('agentEdit.duplicate'), onSelect: onDuplicate },
    { key: 'link', label: t('agentEdit.copyLink'), onSelect: () => void copyText(window.location.href).then(setCopied), onlyLooks: true },
    { key: 'delete', label: t('agentEdit.delete'), onSelect: onDelete },
  ];
  const note = copied === undefined ? t(`agentEdit.saving.${saving}`) : t(copied ? 'agentEdit.linkCopied' : 'agentEdit.linkNotCopied');

  return (
    <PageHead
      leading={(
        <>
          <QuietButton href={back.href} onClick={back.onClick} sx={{ mx: -0.75, px: 0.75, color: 'text.secondary', fontWeight: 'fontWeightRegular' }}>{back.label}</QuietButton>
          <Typography component="span" aria-hidden color="textSecondary">/</Typography>
        </>
      )}
      compact
      title={<TextToChange key={agent.id} variant="h3" isRequired value={agent.name} label={t('agentEdit.rename')} onChange={name => work.change(current => ({ ...current, name }))} />}
      badge={(
        <>
          <Typography role="status" variant="body2" color={saving === 'not-saved' ? 'error' : 'textSecondary'}>{note}</Typography>
          <TextToChange
            variant="body2"
            value={agent.description ?? ''}
            label={t('agentEdit.changeDescription')}
            placeholder={t('agentEdit.addDescription')}
            onChange={description => work.change(({ description: _old, ...current }) => description ? { ...current, description } : current)}
          />
        </>
      )}
      action={(
        <>
          <MainButton onClick={onTry}>{t('agentEdit.tryIt')}</MainButton>
          <MoreMenu label={t('agentEdit.moreFor', { name: agent.name })} items={more} />
        </>
      )}
    />
  );
}
