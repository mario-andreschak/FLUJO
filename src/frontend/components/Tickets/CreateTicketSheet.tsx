'use client';

import { useState, type FormEvent } from 'react';
import { Alert, Stack } from '@mui/material';
import { Field, MainButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { ticketService } from '@/frontend/services/ticket';
import type { Ticket } from '@/shared/types/ticket';

export function CreateTicketSheet({ open, onClose, onCreated }: {
  open: boolean;
  onClose: () => void;
  onCreated: (ticket: Ticket) => void;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [isSaving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setTitle('');
    setMessage('');
    setFailed(false);
  });

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!message.trim() || isSaving) return;
    setSaving(true);
    setFailed(false);
    try {
      const made = await ticketService.createTicket({
        ...(title.trim() ? { title: title.trim() } : {}),
        message: message.trim(),
        source: 'person',
      });
      onCreated(made);
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} title={t('tickets.form.create')} onClose={onClose}>
      <Stack component="form" spacing={2} onSubmit={create}>
        {failed && <Alert severity="error">{t('tickets.toast.actionFailed')}</Alert>}
        <Field
          autoFocus
          label={t('tickets.form.title')}
          value={title}
          onChange={event => setTitle(event.target.value)}
        />
        <Field
          multiline
          minRows={5}
          label={t('tickets.form.message')}
          value={message}
          onChange={event => setMessage(event.target.value)}
        />
        <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
          <MainButton type="submit" disabled={!message.trim() || isSaving}>{t('common.create')}</MainButton>
        </Stack>
      </Stack>
    </Sheet>
  );
}
