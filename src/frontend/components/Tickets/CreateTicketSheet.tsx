'use client';

import { useState, type FormEvent } from 'react';
import { Stack } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { Field, MainButton, Sheet, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { createDraftStore } from '@/frontend/hooks/useDrafts';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { ticketService } from '@/frontend/services/ticket';
import { reasonOf } from '@/frontend/utils/request';
import type { Ticket } from '@/shared/types/ticket';

interface NewTicketDraft {
  title: string;
  message: string;
}

const EMPTY_TICKET: NewTicketDraft = { title: '', message: '' };

const { useDraft: useNewTicketDraft } = createDraftStore<NewTicketDraft>({
  isFilled: ({ title, message }) => Boolean(title.trim() || message.trim()),
});

export function CreateTicketSheet({ open, onClose, onCreated }: {
  open: boolean;
  onClose: () => void;
  onCreated: (ticket: Ticket) => void;
}) {
  const { t } = useI18n();
  const [draft = EMPTY_TICKET, setDraft] = useNewTicketDraft('new');
  const { title, message } = draft;
  const [isSaving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string>();
  useResetOnChange(open, (isOpen) => {
    if (isOpen) setFailed(undefined);
  });

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!message.trim() || isSaving) return;
    setSaving(true);
    setFailed(undefined);
    try {
      const made = await ticketService.createTicket({
        ...(title.trim() ? { title: title.trim() } : {}),
        message: message.trim(),
        source: 'person',
      });
      setDraft(undefined);
      onCreated(made);
      onClose();
    } catch (error) {
      setFailed(reasonOf(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} title={t('tickets.form.create')} onClose={onClose}>
      <Stack component="form" spacing={2} onSubmit={create}>
        <Failed reason={failed}>{t('tickets.toast.actionFailed')}</Failed>
        <Field
          autoFocus
          label={t('tickets.form.title')}
          value={title}
          onChange={event => setDraft(now => ({ ...(now ?? EMPTY_TICKET), title: event.target.value }))}
        />
        <Field
          multiline
          minRows={5}
          label={t('tickets.form.message')}
          value={message}
          onChange={event => setDraft(now => ({ ...(now ?? EMPTY_TICKET), message: event.target.value }))}
        />
        <SheetFooter>
          <MainButton type="submit" disabled={!message.trim() || isSaving}>{t('common.create')}</MainButton>
        </SheetFooter>
      </Stack>
    </Sheet>
  );
}
