"use client";

import {
  Alert,
  Box,
  Button,
  Container,
  LinearProgress,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { personasService } from '@/frontend/services/personas';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { PersonaCreationDraft } from '@/shared/types/enduringAgent';
import type { TrashEntry } from '@/shared/types/trash';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { TrashUndoToast } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import PersonaCreationWizard from './PersonaCreationWizard';
import PersonasGallery from './PersonasGallery';
import { invalidatePersonaSummaryCache } from './personaQueries';

/** The list of the agents with memory, with unfinished ones and the way to a new one. */
export default function PersonasDesk() {
  const { t, formatDate } = useI18n();
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const [drafts, setDrafts] = useState<PersonaCreationDraft[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(true);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [resumeDraft, setResumeDraft] = useState<PersonaCreationDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { notices: deleted, showDeleted, hideDeleted } = useDeletedNotices();

  const fetchDrafts = useCallback(() => personasService.listDrafts()
    .then((saved) => {
      setDrafts(saved);
      setDraftsError(null);
    })
    .catch((cause) => {
      setDraftsError(cause instanceof Error ? cause.message : t('personas.create.draftsLoadFailed'));
      return false;
    })
    .finally(() => {
      setDraftsLoading(false);
    }), [t]);

  const loadDrafts = useCallback(() => {
    setDraftsLoading(true);
    setDraftsError(null);
    return fetchDrafts();
  }, [fetchDrafts]);

  useUpToDate(['personas'], fetchDrafts, { apartMs: 5_000 });

  const forgetDraft = useCallback((draft: PersonaCreationDraft, trashed: TrashEntry | undefined) => {
    setDrafts((current) => current.filter((candidate) => candidate.id !== draft.id));
    if (trashed) showDeleted(draft.payload.name.trim() || t('personas.create.untitledDraft'), { trashId: trashed.id });
  }, [showDeleted, t]);

  const discardDraft = useCallback(async (draft: PersonaCreationDraft) => {
    setBusy(true);
    setActionError(null);
    try {
      forgetDraft(draft, await personasService.deleteDraft(draft.id));
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('personas.create.draftDiscardFailed'));
      await loadDrafts();
    } finally {
      setBusy(false);
    }
  }, [forgetDraft, loadDrafts, t]);

  const startConversation = useCallback(async (persona: { id: string; name: string }) => {
    setBusy(true);
    setActionError(null);
    try {
      const now = Date.now();
      const conversation = await personasService.startConversation({
        id: uuidv4(),
        title: t('personas.talk.conversationTitle', { name: persona.name }),
        flowId: null,
        personaTargetId: persona.id,
        createdAt: now,
        updatedAt: now,
      });
      invalidatePersonaSummaryCache();
      router.push(withWorkspaceUrl(magicLinkPath({ kind: 'conversation', id: conversation.id })));
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('personas.action.failed'));
      setBusy(false);
    }
  }, [router, t]);

  return (
    <Container maxWidth="xl" sx={{ py: { xs: 2, md: 3.5 } }}>
      {busy && <LinearProgress aria-label={t('personas.loading')} sx={{ position: 'fixed', inset: '0 0 auto', zIndex: 1500 }} />}
      {actionError && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setActionError(null)}>{actionError}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}
      <Stack spacing={3}>
        {(draftsLoading || draftsError || drafts.length > 0) && (
          <Paper variant="outlined" sx={{ p: { xs: 2, md: 2.5 }, borderRadius: 4 }}>
            <Stack spacing={2}>
              <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ justifyContent: "space-between", gap: 1 }}>
                <Box>
                  <Typography variant="h6" component="h2" sx={{ fontWeight: 760 }}>{t('personas.create.savedDrafts')}</Typography>
                  <Typography color="text.secondary">{t('personas.create.savedDraftsHelp')}</Typography>
                </Box>
                <Button disabled={draftsLoading} startIcon={<ActionIcon.Refresh />} onClick={() => void loadDrafts()}>
                  {t('personas.refresh')}
                </Button>
              </Stack>
              {draftsLoading && <LinearProgress />}
              {draftsError && <Alert severity="warning">{draftsError}</Alert>}
              {drafts.map((item) => (
                <Paper key={item.id} variant="outlined" sx={{ p: 2, borderRadius: 3 }}>
                  <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ justifyContent: "space-between", gap: 2 }}>
                    <Box>
                      <Typography sx={{ fontWeight: 720 }}>
                        {item.payload.name.trim() || t('personas.create.untitledDraft')}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        {t('personas.create.draftUpdated', {
                          date: formatDate(item.updatedAt, {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          }),
                        })}
                      </Typography>
                    </Box>
                    <Stack direction="row" spacing={1}>
                      <Button
                        startIcon={<ActionIcon.Edit />}
                        onClick={() => {
                          setResumeDraft(item);
                          setCreateOpen(true);
                        }}
                      >
                        {t('personas.create.resumeDraft')}
                      </Button>
                      <Button
                        color="error"
                        startIcon={<ActionIcon.Delete />}
                        disabled={busy}
                        onClick={() => void discardDraft(item)}
                      >
                        {t('personas.create.discardDraft')}
                      </Button>
                    </Stack>
                  </Stack>
                </Paper>
              ))}
            </Stack>
          </Paper>
        )}
        <PersonasGallery
          busy={busy}
          onCreate={() => {
            setResumeDraft(null);
            setCreateOpen(true);
          }}
          onTalk={startConversation}
          onRestored={() => void fetchDrafts()}
        />
      </Stack>
      <TrashUndoToast notices={deleted} onClose={hideDeleted} onRestored={fetchDrafts} />
      <PersonaCreationWizard
        open={createOpen}
        draft={resumeDraft}
        onClose={() => {
          setCreateOpen(false);
          setResumeDraft(null);
        }}
        onDraftSaved={(saved) => {
          setNotice(t('personas.create.draftSaved'));
          setDrafts((current) => [
            saved,
            ...current.filter((candidate) => candidate.id !== saved.id),
          ]);
          setCreateOpen(false);
          setResumeDraft(null);
        }}
        onDraftDiscarded={(draft, trashed) => {
          forgetDraft(draft, trashed);
          setResumeDraft(null);
        }}
        onCreated={(detail) => {
          setCreateOpen(false);
          setResumeDraft(null);
          invalidatePersonaSummaryCache();
          router.push(withWorkspaceUrl(
            `/personas/${encodeURIComponent(detail.persona.id)}?area=overview`,
          ));
        }}
      />
    </Container>
  );
}
