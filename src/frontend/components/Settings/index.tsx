"use client";

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Chip,
  FormControl,
  InputLabel,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  MenuItem,
  Paper,
  Select,
  SelectChangeEvent,
  Stack,
  Typography,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import AttachFileRoundedIcon from '@mui/icons-material/AttachFileRounded';
import BackupRoundedIcon from '@mui/icons-material/BackupRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import DataObjectRoundedIcon from '@mui/icons-material/DataObjectRounded';
import DnsRoundedIcon from '@mui/icons-material/DnsRounded';
import GroupRoundedIcon from '@mui/icons-material/GroupRounded';
import LockRoundedIcon from '@mui/icons-material/LockRounded';
import FolderSharedRoundedIcon from '@mui/icons-material/FolderSharedRounded';
import LanguageRoundedIcon from '@mui/icons-material/LanguageRounded';
import MicRoundedIcon from '@mui/icons-material/MicRounded';
import PaletteRoundedIcon from '@mui/icons-material/PaletteRounded';
import PrivacyTipRoundedIcon from '@mui/icons-material/PrivacyTipRounded';
import PublicRoundedIcon from '@mui/icons-material/PublicRounded';
import RocketLaunchRoundedIcon from '@mui/icons-material/RocketLaunchRounded';
import SpeedRoundedIcon from '@mui/icons-material/SpeedRounded';
import SettingsSuggestRoundedIcon from '@mui/icons-material/SettingsSuggestRounded';
import SystemUpdateAltRoundedIcon from '@mui/icons-material/SystemUpdateAltRounded';
import TuneRoundedIcon from '@mui/icons-material/TuneRounded';
import EncryptionSettings from './EncryptionSettings';
import ThemeSettings from './ThemeSettings';
import GlobalEnvSettings from './GlobalEnvSettings';
import BackupSettings from './BackupSettings';
import SpeechRecognitionSettings from './SpeechRecognitionSettings';
import UpdateSettings from './UpdateSettings';
import OnboardingSettings from './OnboardingSettings';
import RunningAndLimitsSettings from './RunningAndLimitsSettings';
import PrivacySettings from './PrivacySettings';
import ModelAccessSettings from './ModelAccessSettings';
import LanguageSettings from './LanguageSettings';
import NetworkExposureSettings from './NetworkExposureSettings';
import RuntimeEnvironmentSettings from './RuntimeEnvironmentSettings';
import McpStartupSettings from './McpStartupSettings';
import FolderAccessSettings from './FolderAccessSettings';
import ChatFilesSettings from './ChatFilesSettings';
import UserAccountsSettings from './UserAccountsSettings';
import AgentCapacitySettings from './AgentCapacitySettings';
import UltrateamSettings from './UltrateamSettings';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import type { TranslationKey } from '@/frontend/i18n';

type SettingsSectionId =
  | 'network'
  | 'users'
  | 'modelAccess'
  | 'folderAccess'
  | 'runtimeEnv'
  | 'mcpStartup'
  | 'agentCapacity'
  | 'ultrateam'
  | 'globalEnv'
  | 'encryption'
  | 'backup'
  | 'theme'
  | 'language'
  | 'speech'
  | 'chatFiles'
  | 'onboarding'
  | 'updates'
  | 'privacy'
  | 'limits';

interface SettingsSection {
  id: SettingsSectionId;
  titleKey: TranslationKey;
  descriptionKey: TranslationKey;
  icon: React.ElementType;
  component: React.ComponentType;
}

interface SettingsCategory {
  id: string;
  titleKey: TranslationKey;
  descriptionKey: TranslationKey;
  sectionIds: SettingsSectionId[];
}

const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    id: 'language',
    titleKey: 'language.title',
    descriptionKey: 'language.description',
    icon: LanguageRoundedIcon,
    component: LanguageSettings,
  },
  {
    id: 'theme',
    titleKey: 'settings.section.theme',
    descriptionKey: 'settings.section.themeDescription',
    icon: PaletteRoundedIcon,
    component: ThemeSettings,
  },
  {
    id: 'speech',
    titleKey: 'settings.section.speech',
    descriptionKey: 'settings.section.speechDescription',
    icon: MicRoundedIcon,
    component: SpeechRecognitionSettings,
  },
  {
    id: 'chatFiles',
    titleKey: 'settings.section.chatFiles',
    descriptionKey: 'settings.section.chatFilesDescription',
    icon: AttachFileRoundedIcon,
    component: ChatFilesSettings,
  },
  {
    id: 'onboarding',
    titleKey: 'settings.section.onboarding',
    descriptionKey: 'settings.section.onboardingDescription',
    icon: RocketLaunchRoundedIcon,
    component: OnboardingSettings,
  },
  {
    id: 'updates',
    titleKey: 'settings.section.updates',
    descriptionKey: 'settings.section.updatesDescription',
    icon: SystemUpdateAltRoundedIcon,
    component: UpdateSettings,
  },
  {
    id: 'backup',
    titleKey: 'settings.section.backup',
    descriptionKey: 'settings.section.backupDescription',
    icon: BackupRoundedIcon,
    component: BackupSettings,
  },
  {
    id: 'encryption',
    titleKey: 'settings.section.encryption',
    descriptionKey: 'settings.section.encryptionDescription',
    icon: LockRoundedIcon,
    component: EncryptionSettings,
  },
  {
    id: 'users',
    titleKey: 'settings.section.users',
    descriptionKey: 'settings.section.usersDescription',
    icon: GroupRoundedIcon,
    component: UserAccountsSettings,
  },
  {
    id: 'network',
    titleKey: 'settings.section.network',
    descriptionKey: 'settings.section.networkDescription',
    icon: PublicRoundedIcon,
    component: NetworkExposureSettings,
  },
  {
    id: 'privacy',
    titleKey: 'settings.section.privacy',
    descriptionKey: 'settings.section.privacyDescription',
    icon: PrivacyTipRoundedIcon,
    component: PrivacySettings,
  },
  {
    id: 'modelAccess',
    titleKey: 'settings.section.modelAccess',
    descriptionKey: 'settings.section.modelAccessDescription',
    icon: LockRoundedIcon,
    component: ModelAccessSettings,
  },
  {
    id: 'folderAccess',
    titleKey: 'settings.section.folderAccess',
    descriptionKey: 'settings.section.folderAccessDescription',
    icon: FolderSharedRoundedIcon,
    component: FolderAccessSettings,
  },
  {
    id: 'runtimeEnv',
    titleKey: 'settings.section.runtimeEnv',
    descriptionKey: 'settings.section.runtimeEnvDescription',
    icon: DnsRoundedIcon,
    component: RuntimeEnvironmentSettings,
  },
  {
    id: 'globalEnv',
    titleKey: 'settings.section.globalEnv',
    descriptionKey: 'settings.section.globalEnvDescription',
    icon: DataObjectRoundedIcon,
    component: GlobalEnvSettings,
  },
  {
    id: 'mcpStartup',
    titleKey: 'settings.section.mcpStartup',
    descriptionKey: 'settings.section.mcpStartupDescription',
    icon: DnsRoundedIcon,
    component: McpStartupSettings,
  },
  {
    id: 'agentCapacity',
    titleKey: 'settings.section.agentCapacity',
    descriptionKey: 'settings.section.agentCapacityDescription',
    icon: TuneRoundedIcon,
    component: AgentCapacitySettings,
  },
  {
    id: 'ultrateam',
    titleKey: 'settings.section.ultrateam',
    descriptionKey: 'settings.section.ultrateamDescription',
    icon: TuneRoundedIcon,
    component: UltrateamSettings,
  },
  {
    id: 'limits',
    titleKey: 'settings.section.limits',
    descriptionKey: 'settings.section.limitsDescription',
    icon: SpeedRoundedIcon,
    component: RunningAndLimitsSettings,
  },
];

/** Everyday sections first; technical ones wait under one "Advanced" heading (#1564). */
const SETTINGS_CATEGORIES: SettingsCategory[] = [
  {
    id: 'everyday',
    titleKey: 'settings.category.everyday',
    descriptionKey: 'settings.category.everydayDescription',
    sectionIds: ['language', 'theme', 'speech', 'chatFiles', 'onboarding', 'updates', 'backup'],
  },
  {
    id: 'safety',
    titleKey: 'settings.category.safety',
    descriptionKey: 'settings.category.safetyDescription',
    sectionIds: ['encryption', 'users', 'network', 'privacy'],
  },
  {
    id: 'advanced',
    titleKey: 'settings.category.advanced',
    descriptionKey: 'settings.category.advancedDescription',
    sectionIds: ['modelAccess', 'folderAccess', 'runtimeEnv', 'globalEnv', 'mcpStartup', 'agentCapacity', 'ultrateam', 'limits'],
  },
];

/** Sections that had another address until 3.51. */
const FORMER_SECTION_IDS: Record<string, SettingsSectionId> = { experimental: 'limits' };

const isSectionId = (value: string | undefined): value is SettingsSectionId => SETTINGS_SECTIONS.some((section) => section.id === value);

/**
 * The open section lives in the address (`/settings?section=users`), so a link opens it and a
 * reload (turning sign-in on or off reloads the page) keeps the person where they were.
 */
function showSectionInAddress(id: SettingsSectionId): void {
  const url = new URL(window.location.href);
  url.searchParams.set('section', id);
  window.history.replaceState(window.history.state, '', url);
}

export default function Settings({ initialSection: address }: { initialSection?: string } = {}) {
  const initialSection = FORMER_SECTION_IDS[address ?? ''] ?? address;
  const theme = useTheme();
  const { t } = useI18n();
  const { settingsSaveProblem, dismissSettingsSaveProblem } = useStorage();
  useEffect(() => dismissSettingsSaveProblem, [dismissSettingsSaveProblem]);
  const [activeSectionId, setActiveSection] = useState<SettingsSectionId>(isSectionId(initialSection) ? initialSection : 'language');
  const setActiveSectionId = (id: SettingsSectionId) => {
    setActiveSection(id);
    showSectionInAddress(id);
  };

  const sectionsById = useMemo(
    () =>
      new Map<SettingsSectionId, SettingsSection>(
        SETTINGS_SECTIONS.map((section) => [section.id, section])
      ),
    []
  );
  const activeSection = sectionsById.get(activeSectionId) ?? SETTINGS_SECTIONS[0];
  const ActiveSectionIcon = activeSection.icon;
  const mobileMenuItems = SETTINGS_CATEGORIES.flatMap((category) => [
    <ListSubheader key={`${category.id}-heading`}>{t(category.titleKey)}</ListSubheader>,
    ...category.sectionIds.map((sectionId) => {
      const section = sectionsById.get(sectionId);
      if (!section) return null;
      const SectionIcon = section.icon;
      return (
        <MenuItem key={section.id} value={section.id}>
          <ListItemIcon>
            <SectionIcon fontSize="small" />
          </ListItemIcon>
          {t(section.titleKey)}
        </MenuItem>
      );
    }),
  ]);

  const handleMobileSectionChange = (event: SelectChangeEvent<SettingsSectionId>) => {
    setActiveSectionId(event.target.value as SettingsSectionId);
  };

  return (
    <Box
      component="section"
      sx={{
        minHeight: '100%',
        px: { xs: 2, sm: 3, lg: 4 },
        py: { xs: 2, sm: 3, lg: 4 },
        background:
          theme.palette.mode === 'dark'
            ? `radial-gradient(circle at 12% 8%, ${alpha(theme.palette.primary.main, 0.1)}, transparent 28%)`
            : `radial-gradient(circle at 12% 8%, ${alpha(theme.palette.primary.main, 0.07)}, transparent 30%)`,
      }}
    >
      <Box sx={{ width: '100%', maxWidth: 1440, mx: 'auto' }}>
        <Paper
          component="header"
          variant="outlined"
          sx={{
            position: 'relative',
            overflow: 'hidden',
            mb: { xs: 2, md: 3 },
            p: { xs: 2.5, sm: 3.5, md: 4 },
            borderRadius: 4,
            background: `linear-gradient(135deg, ${alpha(
              theme.palette.primary.main,
              theme.palette.mode === 'dark' ? 0.2 : 0.12
            )} 0%, ${alpha(theme.palette.background.paper, 0.96)} 58%, ${alpha(
              theme.palette.info.main,
              theme.palette.mode === 'dark' ? 0.1 : 0.06
            )} 100%)`,
            boxShadow:
              theme.palette.mode === 'dark'
                ? '0 24px 70px rgba(0, 0, 0, 0.24)'
                : '0 24px 70px rgba(31, 41, 55, 0.08)',
            '&::after': {
              content: '""',
              position: 'absolute',
              width: 260,
              height: 260,
              right: -90,
              top: -130,
              borderRadius: '50%',
              background: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.12 : 0.08),
              filter: 'blur(2px)',
              pointerEvents: 'none',
            },
          }}
        >
          <Stack
            direction="row"
            spacing={3}
            sx={{ alignItems: "center", justifyContent: "space-between",  position: 'relative', zIndex: 1 }}
          >
            <Box>
              <Chip
                icon={<TuneRoundedIcon />}
                label={t('settings.controls')}
                size="small"
                variant="outlined"
                sx={{
                  mb: 1.5,
                  borderColor: alpha(theme.palette.primary.main, 0.3),
                  bgcolor: alpha(theme.palette.background.paper, 0.52),
                  fontWeight: 650,
                }}
              />
              <Typography
                component="h1"
                variant="h3"
                sx={{
                  mb: 1,
                  fontSize: { xs: '2rem', sm: '2.5rem', md: '3rem' },
                  letterSpacing: '-0.04em',
                  lineHeight: 1.04,
                }}
              >
                {t('settings.title')}
              </Typography>
              <Typography color="text.secondary" sx={{ maxWidth: 660, fontSize: { sm: '1.05rem' } }}>
                {t('settings.intro')}
              </Typography>
            </Box>

            <Box
              aria-hidden
              sx={{
                display: { xs: 'none', sm: 'grid' },
                placeItems: 'center',
                flex: '0 0 auto',
                width: { sm: 88, md: 108 },
                height: { sm: 88, md: 108 },
                borderRadius: 4,
                color: 'primary.main',
                border: `1px solid ${alpha(theme.palette.primary.main, 0.22)}`,
                bgcolor: alpha(theme.palette.background.paper, 0.56),
                backdropFilter: 'blur(14px)',
                boxShadow: `inset 0 1px 0 ${alpha(theme.palette.common.white, 0.15)}`,
              }}
            >
              <SettingsSuggestRoundedIcon sx={{ fontSize: { sm: 46, md: 58 } }} />
            </Box>
          </Stack>
        </Paper>

        <Paper
          variant="outlined"
          sx={{
            display: { xs: 'block', md: 'none' },
            p: 1.5,
            mb: 2,
            borderRadius: 3,
            boxShadow: theme.shadows[1],
          }}
        >
          <FormControl fullWidth size="small">
            <InputLabel id="mobile-settings-section-label">{t('settings.sectionLabel')}</InputLabel>
            <Select<SettingsSectionId>
              labelId="mobile-settings-section-label"
              value={activeSectionId}
              label={t('settings.sectionLabel')}
              onChange={handleMobileSectionChange}
              renderValue={() => (
                <Stack direction="row" sx={{ alignItems: "center" }} spacing={1.25}>
                  <ActiveSectionIcon color="primary" fontSize="small" />
                  <Typography variant="body2" sx={{ fontWeight: 650 }}>
                    {t(activeSection.titleKey)}
                  </Typography>
                </Stack>
              )}
            >
              {mobileMenuItems}
            </Select>
          </FormControl>
        </Paper>

        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '300px minmax(0, 1fr)', lg: '320px minmax(0, 1fr)' },
            gap: { xs: 2, md: 3 },
            alignItems: 'start',
          }}
        >
          <Stack
            component="nav"
            aria-label={t('settings.sectionsAria')}
            spacing={1.5}
            sx={{ display: { xs: 'none', md: 'flex' } }}
          >
            {SETTINGS_CATEGORIES.map((category) => (
              <Paper
                key={category.id}
                variant="outlined"
                sx={{
                  p: 1,
                  borderRadius: 3,
                  boxShadow: theme.shadows[1],
                  bgcolor: alpha(theme.palette.background.paper, 0.88),
                }}
              >
                <Box sx={{ px: 1.25, pt: 1, pb: 1.25 }}>
                  <Typography variant="overline" color="text.secondary" sx={{ fontWeight: 750, letterSpacing: '0.1em' }}>
                    {t(category.titleKey)}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                    {t(category.descriptionKey)}
                  </Typography>
                </Box>

                <List disablePadding>
                  {category.sectionIds.map((sectionId) => {
                    const section = sectionsById.get(sectionId);
                    if (!section) return null;
                    const SectionIcon = section.icon;
                    const selected = activeSectionId === section.id;

                    return (
                      <ListItemButton
                        key={section.id}
                        id={`settings-nav-${section.id}`}
                        selected={selected}
                        aria-current={selected ? 'page' : undefined}
                        onClick={() => setActiveSectionId(section.id)}
                        sx={{
                          mb: 0.5,
                          minHeight: 52,
                          borderRadius: 2,
                          border: '1px solid transparent',
                          '&:last-of-type': { mb: 0 },
                          '&.Mui-selected': {
                            borderColor: alpha(theme.palette.primary.main, 0.24),
                            bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.16 : 0.09),
                          },
                          '&.Mui-selected:hover': {
                            bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.2 : 0.13),
                          },
                        }}
                      >
                        <ListItemIcon sx={{ minWidth: 44 }}>
                          <Box
                            sx={{
                              display: 'grid',
                              placeItems: 'center',
                              width: 34,
                              height: 34,
                              borderRadius: 1.75,
                              color: selected ? 'primary.main' : 'text.secondary',
                              bgcolor: selected
                                ? alpha(theme.palette.primary.main, 0.13)
                                : alpha(theme.palette.text.primary, 0.05),
                            }}
                          >
                            <SectionIcon fontSize="small" />
                          </Box>
                        </ListItemIcon>
                        <ListItemText
                          primary={t(section.titleKey)}
                          slotProps={{ primary: { sx: {
                            fontSize: '0.9rem',
                            fontWeight: selected ? 700 : 550,
                          } } }}
                        />
                        <ChevronRightRoundedIcon
                          fontSize="small"
                          sx={{
                            color: selected ? 'primary.main' : 'text.disabled',
                            transform: selected ? 'translateX(2px)' : 'none',
                            transition: 'transform 160ms ease',
                          }}
                        />
                      </ListItemButton>
                    );
                  })}
                </List>
              </Paper>
            ))}
          </Stack>

          <Paper
            component="section"
            aria-labelledby={`settings-panel-title-${activeSection.id}`}
            variant="outlined"
            sx={{
              minWidth: 0,
              overflow: 'hidden',
              borderRadius: { xs: 3, md: 4 },
              bgcolor: alpha(theme.palette.background.paper, 0.94),
              boxShadow:
                theme.palette.mode === 'dark'
                  ? '0 24px 70px rgba(0, 0, 0, 0.2)'
                  : '0 24px 70px rgba(31, 41, 55, 0.07)',
            }}
          >
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: { xs: 1.5, sm: 2 },
                p: { xs: 2, sm: 3 },
                borderBottom: 1,
                borderColor: 'divider',
                background: `linear-gradient(120deg, ${alpha(theme.palette.primary.main, 0.08)}, transparent 58%)`,
              }}
            >
              <Box
                sx={{
                  display: 'grid',
                  placeItems: 'center',
                  flex: '0 0 auto',
                  width: { xs: 44, sm: 52 },
                  height: { xs: 44, sm: 52 },
                  borderRadius: 2.5,
                  color: 'primary.main',
                  bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.18 : 0.1),
                  border: `1px solid ${alpha(theme.palette.primary.main, 0.18)}`,
                }}
              >
                <ActiveSectionIcon sx={{ fontSize: { xs: 24, sm: 28 } }} />
              </Box>

              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography
                  id={`settings-panel-title-${activeSection.id}`}
                  component="h2"
                  variant="h4"
                  sx={{ fontSize: { xs: '1.35rem', sm: '1.65rem' }, letterSpacing: '-0.02em' }}
                >
                  {t(activeSection.titleKey)}
                </Typography>
                <Typography color="text.secondary" variant="body2" sx={{ mt: 0.35 }}>
                  {t(activeSection.descriptionKey)}
                </Typography>
              </Box>

              <Chip
                label={`${SETTINGS_SECTIONS.findIndex((section) => section.id === activeSection.id) + 1} / ${SETTINGS_SECTIONS.length}`}
                size="small"
                variant="outlined"
                sx={{ display: { xs: 'none', sm: 'inline-flex' }, color: 'text.secondary' }}
              />
            </Box>

            <Box sx={{ p: { xs: 2, sm: 3, lg: 4 } }}>
              {settingsSaveProblem && (
                <Alert severity="warning" sx={{ mb: 2 }}>
                  {t(settingsSaveProblem === 'admin' ? 'settings.save.adminOnly' : 'settings.save.failed')}
                </Alert>
              )}
              {SETTINGS_SECTIONS.map((section) => {
                const SectionComponent = section.component;
                const selected = activeSection.id === section.id;

                return (
                  <Box
                    key={section.id}
                    hidden={!selected}
                  >
                    <SectionComponent />
                  </Box>
                );
              })}
            </Box>
          </Paper>
        </Box>
      </Box>
    </Box>
  );
}
