"use client";

import {
  AppsRounded,
  ArrowBackRounded,
  AutoStoriesRounded,
  AutoAwesomeRounded,
  BoltRounded,
  ChatBubbleOutlineRounded,
  GroupsRounded,
  HubRounded,
  HistoryRounded,
  MemoryRounded,
  SettingsRounded,
  WorkOutlineRounded,
} from '@mui/icons-material';
import {
  Avatar,
  Box,
  Button,
  Chip,
  Paper,
  Stack,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FocusEvent, type ReactNode, useEffect, useId, useState } from 'react';

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonaDetail } from '@/frontend/services/personas';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { personaMeetingPath } from '@/frontend/components/Meetings/meetingLaunchIntent';
import type { Persona } from '@/shared/types/enduringAgent';

import {
  normalizePersonaArea,
  type PersonaArea,
  type PersonaAreaSubsection,
} from './personaTypes';
import PersonaStatusUpdates from './PersonaStatusUpdates';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

type PersonaNavigationArea = PersonaArea | 'behaviors' | 'apps';

const navigationScrollMargin = 'calc(var(--app-bar-height) + var(--active-subnav-height) + 16px)';

function revealNavigationFocus(event: FocusEvent<HTMLElement>) {
  if (event.target !== event.currentTarget) return;
  event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
}

const PERSONA_NAVIGATION_AREAS = [
  'overview',
  'setup',
  'behaviors',
  'apps',
  'memory',
  'conversations',
  'tasks',
  'history',
  'improvements',
  'settings',
] as const satisfies readonly PersonaNavigationArea[];

const AREA_ICON = {
  overview: BoltRounded,
  setup: HubRounded,
  behaviors: AutoStoriesRounded,
  apps: AppsRounded,
  memory: MemoryRounded,
  conversations: ChatBubbleOutlineRounded,
  tasks: WorkOutlineRounded,
  history: HistoryRounded,
  improvements: AutoAwesomeRounded,
  settings: SettingsRounded,
} satisfies Record<PersonaNavigationArea, typeof BoltRounded>;

function lifecycleColor(
  state: Persona['lifecycleState'],
): 'default' | 'success' | 'warning' | 'error' | 'info' {
  if (state === 'idle') return 'success';
  if (state === 'busy' || state === 'waiting') return 'info';
  if (state === 'error') return 'error';
  if (state === 'sleeping') return 'warning';
  return 'default';
}

export default function PersonaDetailShell({
  detail,
  busy,
  refresh,
  startConversation,
  renderArea,
}: {
  detail: PersonaDetail;
  busy: boolean;
  refresh: () => Promise<void>;
  startConversation: () => Promise<void>;
  renderArea: (area: PersonaArea, subsection: PersonaAreaSubsection) => ReactNode;
}) {
  const { t } = useI18n();
  const { replace } = useRouter();
  const theme = useTheme();
  const navigationId = useId();
  const panelId = `${navigationId}-panel`;
  const [area, setArea] = useState<PersonaArea>('overview');
  const [subsection, setSubsection] = useState<PersonaAreaSubsection>(null);
  const selectedNavigationArea: PersonaNavigationArea = area === 'setup'
    && (subsection === 'behaviors' || subsection === 'apps')
    ? subsection
    : area;
  const lifecycleLabel = detail.persona.lifecycleState === 'busy'
    ? t('personas.status.working')
    : detail.persona.lifecycleState === 'waiting'
      ? t('personas.status.waiting-for-you')
      : detail.persona.lifecycleState === 'sleeping'
        ? t('personas.status.paused')
        : detail.persona.lifecycleState === 'error' || detail.persona.lifecycleState === 'disabled'
          ? t('personas.status.needs-attention')
          : t('personas.status.up-next');

  useEffect(() => {
    const syncFromLocation = () => {
      if (typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      const normalized = normalizePersonaArea(params.get('area'));
      let nextSubsection = normalized.subsection;
      const requestedSection = params.get('section');
      if (
        normalized.area === 'setup'
        && (requestedSection === 'behaviors' || requestedSection === 'apps')
      ) {
        nextSubsection = requestedSection;
      } else if (normalized.area === 'settings' && requestedSection === 'history') {
        nextSubsection = 'history';
      }
      setArea(normalized.area);
      setSubsection(nextSubsection);

      if (normalized.shouldCanonicalize) {
        const sectionQuery = nextSubsection ? `&section=${nextSubsection}` : '';
        replace(withWorkspaceUrl(
          `/personas/${encodeURIComponent(detail.persona.id)}`
          + `?area=${normalized.area}${sectionQuery}`,
        ));
      }
    };
    syncFromLocation();
    window.addEventListener('popstate', syncFromLocation);
    return () => window.removeEventListener('popstate', syncFromLocation);
  }, [detail.persona.id, replace]);

  const selectArea = (next: PersonaNavigationArea) => {
    const nextArea: PersonaArea = next === 'behaviors' || next === 'apps'
      ? 'setup'
      : next;
    const nextSubsection: PersonaAreaSubsection = next === 'behaviors' || next === 'apps'
      ? next
      : null;
    const sectionQuery = nextSubsection ? `&section=${nextSubsection}` : '';
    setArea(nextArea);
    setSubsection(nextSubsection);
    replace(withWorkspaceUrl(
      `/personas/${encodeURIComponent(detail.persona.id)}`
      + `?area=${nextArea}${sectionQuery}`,
    ));
  };

  return (
    <Stack spacing={2.5} sx={{
      minWidth: 0,
      overflowWrap: 'anywhere',
      '& .MuiChip-root': { maxWidth: '100%', height: 'auto' },
      '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere', py: 0.5 },
    }}>
      <Button
        component={Link}
        href={withWorkspaceUrl('/personas')}
        startIcon={<ArrowBackRounded />}
        sx={{ alignSelf: 'flex-start' }}
      >
        {t('personas.back')}
      </Button>
      <Paper
        variant="outlined"
        sx={{
          p: { xs: 2, md: 3 },
          borderRadius: 4,
          background: `linear-gradient(135deg, ${alpha(theme.palette.primary.main, 0.12)}, ${alpha(theme.palette.background.paper, 0.92)} 48%, ${alpha(theme.palette.secondary.main, 0.08)})`,
        }}
      >
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={2.5}
          sx={{ alignItems: { xs: 'flex-start', sm: 'center' } }}
        >
          <Avatar
            src={detail.persona.presentation?.avatarUrl}
            alt={detail.persona.name}
            sx={{
              width: 76,
              height: 76,
              bgcolor: alpha(theme.palette.primary.main, 0.2),
              color: 'primary.main',
              fontSize: 26,
              fontWeight: 800,
            }}
          >
            {detail.persona.name.slice(0, 2).toUpperCase()}
          </Avatar>
          <Box sx={{ flex: 1, minWidth: 0,  maxWidth: '100%' }}>
            <PersonaStatusUpdates
              persona={detail.persona}
              tasks={detail.presentation.tasks}
              workItems={detail.workItems}
              lifecycleLabel={lifecycleLabel}
            />
            <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }} useFlexGap>
              <Typography
                variant="h3"
                component="h1"
                sx={{ fontWeight: 790, letterSpacing: "-0.045em",  maxWidth: '100%' }}
              >
                {detail.persona.name}
              </Typography>
              <Chip
                color={lifecycleColor(detail.persona.lifecycleState)}
                label={lifecycleLabel}
              />
            </Stack>
            <Typography color="text.secondary" sx={{ fontWeight: 650 }}>
              {t('personas.role', {
                role: detail.roleVersion.name,
                version: detail.roleVersion.version,
              })}
            </Typography>
            <Typography sx={{ mt: 0.75, maxWidth: 900 }}>{detail.persona.mission}</Typography>
          </Box>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button
              variant="outlined"
              component={Link}
              href={withWorkspaceUrl(personaMeetingPath(detail.persona))}
              startIcon={<GroupsRounded />}
              disabled={
                busy
                || detail.persona.provisioningState !== 'ready'
                || detail.persona.lifecycleState === 'disabled'
                || detail.persona.lifecycleState === 'error'
              }
            >
              {t('meetings.persona.meet')}
            </Button>
            <Button
              variant="contained"
              startIcon={<ChatBubbleOutlineRounded />}
              onClick={() => void startConversation()}
              disabled={
                busy
                || detail.persona.lifecycleState === 'disabled'
                || detail.persona.lifecycleState === 'error'
              }
            >
              {t('personas.chat')}
            </Button>
          </Stack>
        </Stack>
      </Paper>
      <AllowanceBar entity={{ kind: 'personas', id: detail.persona.id }} />
      <Paper variant="outlined" sx={{ borderRadius: 3, overflow: 'hidden' }}>
        <Tabs
          data-persona-navigation
          value={selectedNavigationArea}
          onChange={(_event, value: PersonaNavigationArea) => selectArea(value)}
          variant="scrollable"
          scrollButtons="auto"
          aria-label={t('personas.title')}
        >
          {PERSONA_NAVIGATION_AREAS.map((key) => {
            const Icon = AREA_ICON[key];
            return (
              <Tab
                key={key}
                id={`${navigationId}-${key}`}
                aria-controls={panelId}
                onFocus={revealNavigationFocus}
                sx={{ scrollMarginTop: navigationScrollMargin }}
                value={key}
                icon={<Icon fontSize="small" />}
                iconPosition="start"
                label={t(`personas.area.${key}`)}
              />
            );
          })}
        </Tabs>
      </Paper>
      <Box
        role="tabpanel"
        id={panelId}
        aria-labelledby={`${navigationId}-${selectedNavigationArea}`}
        tabIndex={0}
        onFocus={revealNavigationFocus}
        sx={{ minWidth: 0, scrollMarginTop: navigationScrollMargin }}
      >
        {renderArea(area, subsection)}
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button
          startIcon={<ActionIcon.Refresh />}
          onClick={() => void refresh()}
          disabled={busy}
        >
          {t('personas.refresh')}
        </Button>
      </Box>
    </Stack>
  );
}
