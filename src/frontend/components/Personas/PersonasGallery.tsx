"use client";

import {
  AddRounded,
  PersonAddRounded,
} from '@mui/icons-material';
import {
  Alert,
  Avatar,
  Box,
  Button,
  CircularProgress,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import { useInterval } from '@/frontend/hooks/timing';

import { RecentlyDeletedMenu } from '@/frontend/components/trash/TrashActions';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonaSummary } from '@/frontend/services/personas/summary';
import {
  getSelectedWorkspace,
  onWorkspaceChanged,
} from '@/frontend/utils/workspaceSelection';

import PersonaSummaryCard from './PersonaSummaryCard';
import {
  invalidatePersonaSummaryCache,
  loadPersonaSummaryPage,
} from './personaQueries';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

const PAGE_SIZE = 24;

interface LoadOptions {
  cursor?: string | null;
  force?: boolean;
  append?: boolean;
  quiet?: boolean;
  retainCount?: number;
}

async function loadSummaryItems({ cursor, force, retainCount, signal }: {
  cursor: string | null;
  force: boolean;
  retainCount: number;
  signal: AbortSignal;
}) {
  let page = await loadPersonaSummaryPage({
    cursor,
    pageSize: retainCount ? Math.min(100, Math.max(PAGE_SIZE, retainCount)) : PAGE_SIZE,
    signal,
    force,
  });
  // Refresh the loaded portion without collapsing pagination or removing
  // later cards. Commit only once all requested summary pages are ready.
  const items = [...page.items];
  while (retainCount > items.length && page.hasMore && page.nextCursor && !signal.aborted) {
    page = await loadPersonaSummaryPage({
      cursor: page.nextCursor,
      pageSize: Math.min(100, retainCount - items.length),
      signal,
      force,
    });
    items.push(...page.items);
  }
  return { page, items };
}

export default function PersonasGallery({
  busy,
  onCreate,
  onTalk,
  onRestored,
}: {
  busy: boolean;
  onCreate: () => void;
  onTalk: (persona: Pick<PersonaSummary, 'id' | 'name'>) => Promise<void>;
  /** An agent or an unfinished one came back from the trash. */
  onRestored: () => void;
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const [items, setItems] = useState<PersonaSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSequence = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);

  const fetchPage = useCallback(({ cursor = null, force = false, append = false, retainCount = 0 }: LoadOptions = {}) => {
    const sequence = ++requestSequence.current;
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    const isCurrent = () => !controller.signal.aborted && sequence === requestSequence.current;
    return loadSummaryItems({ cursor, force, retainCount, signal: controller.signal })
      .then(({ page, items: refreshedItems }) => {
        if (!isCurrent()) return;
        setItems((current) => {
          if (!append) return refreshedItems;
          const merged = new Map(current.map((item) => [item.id, item]));
          page.items.forEach((item) => merged.set(item.id, item));
          return [...merged.values()];
        });
        setNextCursor(page.nextCursor);
        setHasMore(page.hasMore);
      })
      .catch((cause) => {
        if (!isCurrent()) return;
        setError(cause instanceof Error ? cause.message : t('personas.loadFailed'));
      })
      .finally(() => {
        if (sequence === requestSequence.current) {
          activeRequest.current = null;
          setLoading(false);
          setLoadingMore(false);
        }
      });
  }, [t]);

  const load = useCallback((options: LoadOptions = {}) => {
    if (options.append) setLoadingMore(true); else if (!options.quiet) setLoading(true);
    setError(null);
    return fetchPage(options);
  }, [fetchPage]);

  useEffect(() => {
    void fetchPage();
    const unsubscribe = onWorkspaceChanged(() => {
      requestSequence.current += 1;
      activeRequest.current?.abort();
      setItems([]);
      setNextCursor(null);
      setHasMore(false);
    });
    return () => {
      unsubscribe();
      requestSequence.current += 1;
      activeRequest.current?.abort();
    };
  }, [fetchPage]);

  const refreshVisible = useCallback(() => {
    if (document.visibilityState !== 'hidden' && !busy && !loading && !loadingMore && !activeRequest.current) {
      void load({ force: true, quiet: true, retainCount: items.length });
    }
  }, [busy, items.length, load, loading, loadingMore]);
  useInterval(refreshVisible, 10_000);
  useAfterMachineChangeUndone('persona', refreshVisible);
  useEffect(() => {
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [refreshVisible]);

  const refresh = () => {
    invalidatePersonaSummaryCache(getSelectedWorkspace());
    void load({ force: true });
  };

  return (
    <Stack spacing={3}>
      <Box
        sx={{
          display: 'flex',
          alignItems: { xs: 'flex-start', md: 'center' },
          justifyContent: 'space-between',
          gap: 2,
          flexDirection: { xs: 'column', md: 'row' },
        }}
      >
        <Box>
          <Typography variant="overline" color="primary.main" sx={{ fontWeight: 800 }}>
            {t('personas.eyebrow')}
          </Typography>
          <Typography
            variant="h3"
            component="h1"
            sx={{ fontWeight: 780, letterSpacing: '-0.045em' }}
          >
            {t('personas.title')}
          </Typography>
          <Typography color="text.secondary" sx={{ maxWidth: 760, mt: 1 }}>
            {t('personas.description')}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap" }} useFlexGap>
          <Button
            startIcon={<ActionIcon.Refresh />}
            onClick={refresh}
            disabled={busy || loading}
          >
            {t('personas.refresh')}
          </Button>
          <RecentlyDeletedMenu kind={['persona', 'persona-draft']} onRestored={() => { onRestored(); return refresh(); }} />
          <Button variant="contained" startIcon={<PersonAddRounded />} onClick={onCreate}>
            {t('personas.create')}
          </Button>
        </Stack>
      </Box>

      {loading && items.length === 0 ? (
        <Stack sx={{ alignItems: "center", justifyContent: "center", minHeight: "45vh" }} spacing={2} role="status">
          <CircularProgress aria-hidden="true" />
          <Typography color="text.secondary">{t('personas.loading')}</Typography>
        </Stack>
      ) : error && items.length === 0 ? (
        <Alert
          severity="error"
          action={<Button onClick={() => void load({ force: true })}>{t('personas.retry')}</Button>}
        >
          {error}
        </Alert>
      ) : items.length === 0 ? (
        <Paper variant="outlined" sx={{ p: 6, textAlign: 'center', borderRadius: 4 }}>
          <Avatar
            sx={{
              width: 64,
              height: 64,
              mx: 'auto',
              mb: 2,
              bgcolor: alpha(theme.palette.primary.main, 0.15),
              color: 'primary.main',
            }}
          >
            <PersonAddRounded />
          </Avatar>
          <Typography variant="h5" component="h2" sx={{ fontWeight: 750 }}>{t('personas.empty')}</Typography>
          <Typography color="text.secondary" sx={{ maxWidth: 520, mx: 'auto', my: 1.5 }}>
            {t('personas.emptyHelp')}
          </Typography>
          <Button variant="contained" startIcon={<AddRounded />} onClick={onCreate}>
            {t('personas.create')}
          </Button>
        </Paper>
      ) : (
        <>
          {error && (
            <Alert
              severity="warning"
              action={<Button onClick={() => void load({ force: true })}>{t('personas.retry')}</Button>}
            >
              {error}
            </Alert>
          )}
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: {
                xs: 'minmax(0, 1fr)',
                md: 'repeat(2, minmax(0, 1fr))',
                xl: 'repeat(3, minmax(0, 1fr))',
              },
              gap: 2,
            }}
          >
            {items.map((summary) => (
              <PersonaSummaryCard
                key={summary.id}
                summary={summary}
                busy={busy}
                onTalk={onTalk}
              />
            ))}
          </Box>
          {hasMore && nextCursor && (
            <Box sx={{ display: 'flex', justifyContent: 'center' }}>
              <Button
                variant="outlined"
                disabled={loadingMore}
                onClick={() => void load({ cursor: nextCursor, append: true })}
              >
                {loadingMore ? t('personas.loadingMore') : t('personas.loadMore')}
              </Button>
            </Box>
          )}
        </>
      )}
    </Stack>
  );
}
