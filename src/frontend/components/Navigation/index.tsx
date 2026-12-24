"use client";

import {
  AppBar,
  Box,
  Drawer,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Menu,
  MenuItem,
  Stack,
  Tab,
  Tabs,
  Toolbar,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import {
  AccountTreeRounded,
  AddCommentRounded,
  AutoFixHighRounded,
  AutoStoriesRounded,
  BoltRounded,
  Brightness4Rounded,
  Brightness7Rounded,
  ChatBubbleRounded,
  CloseRounded,
  HubRounded,
  GroupsRounded,
  BubbleChartRounded,
  InsightsRounded,
  Inventory2Rounded,
  MemoryRounded,
  MenuBookRounded,
  MenuRounded,
  MoreHorizRounded,
  OpenInNewRounded,
  PeopleAltRounded,
  SatelliteAltRounded,
  SchoolRounded,
  SettingsRounded,
  ScienceRounded,
  WavesRounded,
} from '@mui/icons-material';
import { ElementType, Fragment, Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import BugReportButton from '@/frontend/components/BugReport/BugReportButton';
import AskFlujoButton from '@/frontend/components/AskFlujo/AskFlujoButton';
import WorkspaceTabs from '@/frontend/components/Navigation/WorkspaceTabs';
import LanguageMenu from '@/frontend/components/LanguageMenu';
import CopyLinkButton from '@/frontend/components/shared/CopyLinkButton';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTheme } from '@/frontend/contexts/ThemeContext';
import { useTour } from '@/frontend/contexts/TourContext';
import type { TranslationKey } from '@/frontend/i18n';
import { interceptNavigation } from '@/frontend/utils/navigationGuard';
import { createQuickActionToken, emitNewChatRequest, newChatPath } from '@/frontend/utils/quickActions';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/Navigation');

interface NavLink {
  type: 'link';
  label: TranslationKey;
  path: string;
  tour: string;
  icon: ElementType;
  aliases?: string[];
  experimental?: boolean;
  /** Shown nested under this sibling's path (Roles under Personas). */
  parent?: string;
}

interface NavGroup {
  type: 'group';
  label: TranslationKey;
  icon: ElementType;
  children: NavLink[];
}

type NavItem = NavLink | NavGroup;

const navItems: NavItem[] = [
  { type: 'link', label: 'nav.aiSetup', path: '/models', tour: 'nav-models', icon: MemoryRounded },
  { type: 'link', label: 'nav.connectedApps', path: '/mcp', tour: 'nav-mcp', icon: HubRounded },
  { type: 'link', label: 'nav.agents', path: '/flows', tour: 'nav-flows', icon: AccountTreeRounded },
  { type: 'link', label: 'nav.talk', path: '/chat', tour: 'nav-chat', icon: ChatBubbleRounded },
  { type: 'link', label: 'nav.fleet', path: '/fleet', tour: 'nav-fleet', icon: SatelliteAltRounded },
  {
    type: 'group',
    label: 'nav.more',
    icon: MoreHorizRounded,
    // Stable sections first (More opens on Automations); experimental ones are
    // grouped under one "Experimental" menu in the subnav and drawer (#1278).
    children: [
      {
        type: 'link',
        label: 'nav.automations',
        path: '/automation/triggers',
        aliases: ['/executions'],
        tour: 'nav-executions',
        icon: BoltRounded,
      },
      {
        type: 'link',
        label: 'nav.meetings',
        path: '/meetings',
        tour: 'nav-meetings',
        icon: GroupsRounded,
      },
      { type: 'link', label: 'harness.title', path: '/harness', tour: 'nav-harness', icon: AutoFixHighRounded },
      { type: 'link', label: 'nav.help', path: '/docs', tour: 'nav-docs', icon: MenuBookRounded },
      { type: 'link', label: 'nav.settings', path: '/settings', tour: 'nav-settings', icon: SettingsRounded },
      {
        type: 'link',
        label: 'nav.personas',
        path: '/personas',
        tour: 'nav-personas',
        icon: PeopleAltRounded,
        experimental: true,
      },
      {
        type: 'link',
        label: 'nav.roles',
        path: '/roles',
        tour: 'nav-roles',
        icon: AutoStoriesRounded,
        experimental: true,
        parent: '/personas',
      },
      {
        type: 'link',
        label: 'nav.packages',
        path: '/packages',
        tour: 'nav-packages',
        icon: Inventory2Rounded,
        experimental: true,        
      },
      {
        type: 'link',
        label: 'nav.activity',
        path: '/statistics',
        tour: 'nav-statistics',
        icon: InsightsRounded,
        experimental: true,        
      },
      {
        type: 'link',
        label: 'nav.chainChat',
        path: '/chain-chat',
        tour: 'nav-chain-chat',
        icon: BubbleChartRounded,
        experimental: true,
      },
      {
        type: 'link',
        label: 'waves.title',
        path: '/automation/waves',
        aliases: ['/waves'],
        tour: 'nav-waves',
        icon: WavesRounded,
        experimental: true,
      },
    ],
  },
];

const HELP_PATH = '/docs';
/** Below this width the top links move into the menu drawer; a 1280 px laptop keeps them in view (#1510). */
export const COMPACT_NAVIGATION_QUERY = '(max-width:1199px)';
/** Between 1200 and 1439 px the links drop their icons so every language fits in one row. */
const LAPTOP_LINK_SX = { '@media (max-width:1439px)': { px: 1, '& > .MuiSvgIcon-root': { display: 'none' } } };
const EXPERIMENTAL_TAB = '__experimental';
const DOCS_BASE = 'https://github.com/mario-andreschak/FLUJO/blob/main/';
/** Per-page guides offered under Help → FLUJO help. */
const PAGE_HELP: Array<{ label: TranslationKey; doc: string }> = [
  { label: 'nav.aiSetup', doc: 'docs/features/models' },
  { label: 'nav.connectedApps', doc: 'docs/features/mcp' },
  { label: 'nav.agents', doc: 'docs/features/flows' },
  { label: 'nav.talk', doc: 'docs/getting-started/README.md' },
  { label: 'nav.fleet', doc: 'docs/features/fleet.md' },
  { label: 'nav.automations', doc: 'docs/features/scheduled-occurrences.md' },
  { label: 'harness.title', doc: 'docs/features/improve-agents.md' },
];

const isActive = (item: NavLink, pathname: string) =>
  pathname === item.path || pathname.startsWith(`${item.path}/`) || item.aliases?.includes(pathname) === true;

interface NavigationEntriesProps {
  items: NavItem[];
  pathname: string;
  mobile?: boolean;
  onNavigate: (href: string) => (event: React.MouseEvent) => void;
  /** Mobile drawer only: start the guided tour from Help. */
  onStartTour?: () => void;
}

const drawerSubheaderSx = {
  mt: 1.5,
  mb: 0.5,
  px: 2.5,
  color: 'text.secondary',
  bgcolor: 'transparent',
  fontWeight: 570,
  lineHeight: 2.4,
} as const;

function NavigationEntries({ items, pathname, mobile = false, onNavigate, onStartTour }: NavigationEntriesProps) {
  const { t } = useI18n();

  const renderLink = (item: NavLink, nested = false) => {
    const active = isActive(item, pathname);
    const Icon = item.icon;

    if (mobile) {
      return (
        <ListItemButton
          key={item.path}
          component={Link}
          className={`living-watershed-mobile-nav-link${active ? ' is-active' : ''}`}
          href={item.path}
          aria-current={active ? 'page' : undefined}
          data-tour={item.tour}
          onClick={onNavigate(item.path)}
          selected={active}
          sx={{
            mx: 1,
            mb: 0.5,
            pl: item.parent ? 5 : nested ? 3 : 1.5,
            minHeight: 48,
            '&.Mui-selected': {
              borderColor: 'primary.main',
            },
          }}
        >
          <ListItemIcon sx={{ minWidth: 38, color: active ? 'primary.light' : 'text.secondary' }}>
            <Icon fontSize="small" />
          </ListItemIcon>
          <ListItemText
            primary={t(item.label)}
            slotProps={{ primary: { sx: { fontWeight: active ? 700 : 590 } } }}
          />
          {active && (
            <Box
              aria-hidden="true"
              sx={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                bgcolor: 'primary.main',
              }}
            />
          )}
        </ListItemButton>
      );
    }

    return (
      <Box
        key={item.path}
        component={Link}
        className={`living-watershed-nav-link${active ? ' is-active' : ''}`}
        href={item.path}
        aria-current={active ? 'page' : undefined}
        data-tour={item.tour}
        onClick={onNavigate(item.path)}
        sx={{
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.6,
          minHeight: 32,
          px: 1.1,
          border: '1px solid',
          borderColor: active ? 'primary.main' : 'transparent',
          borderRadius: 1,
          color: active ? 'text.primary' : 'text.secondary',
          bgcolor: active ? 'action.selected' : 'transparent',
          textDecoration: 'none',
          typography: 'body2',
          fontWeight: active ? 680 : 580,
          whiteSpace: 'nowrap',
          ...LAPTOP_LINK_SX,
          '&::after': active ? {
            position: 'absolute',
            right: 10,
            bottom: -1,
            left: 10,
            height: 2,
            borderRadius: 2,
            content: '""',
            backgroundColor: 'primary.main',
          } : undefined,
          '&:hover': {
            color: 'text.primary',
            bgcolor: 'action.hover',
          },
        }}
      >
        <Icon fontSize="small" sx={{ color: active ? 'primary.main' : 'text.secondary' }} />
        {t(item.label)}
      </Box>
    );
  };

  return (
    <>
      {items.map((item) => {
        if (item.type === 'link') return renderLink(item);

        if (mobile) {
          const experimental = item.children.filter((child) => child.experimental);
          return (
            <Fragment key={item.label}>
              <ListSubheader component="div" disableSticky sx={drawerSubheaderSx}>
                {t(item.label)}
              </ListSubheader>
              {item.children.filter((child) => !child.experimental).map((child) => (
                <Fragment key={child.path}>
                  {child.path === HELP_PATH && onStartTour && (
                    <ListItemButton onClick={onStartTour} sx={{ mx: 1, mb: 0.5, pl: 3, minHeight: 48 }}>
                      <ListItemIcon sx={{ minWidth: 38, color: 'text.secondary' }}><SchoolRounded fontSize="small" /></ListItemIcon>
                      <ListItemText primary={t('nav.helpTutorials')} />
                    </ListItemButton>
                  )}
                  {renderLink(child.path === HELP_PATH ? { ...child, label: 'nav.helpApi' } : child, true)}
                </Fragment>
              ))}
              {experimental.length > 0 && (
                <>
                  <ListSubheader component="div" disableSticky sx={drawerSubheaderSx}>
                    {t('nav.experimental')}
                  </ListSubheader>
                  {experimental.map((child) => renderLink(child, true))}
                </>
              )}
            </Fragment>
          );
        }

        const active = item.children.some((child) => isActive(child, pathname));
        const landingPage = item.children[0];
        const Icon = item.icon;

        return (
          <Box
            key={item.label}
            component={Link}
            className={`living-watershed-nav-link living-watershed-nav-group-link${active ? ' is-active' : ''}`}
            href={landingPage.path}
            aria-current={isActive(landingPage, pathname) ? 'page' : undefined}
            data-tour={landingPage.tour}
            onClick={onNavigate(landingPage.path)}
            sx={{
              position: 'relative',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.7,
              minHeight: 42,
              px: 1.35,
              border: '1px solid',
              borderColor: active ? 'primary.main' : 'transparent',
              borderRadius: 1,
              color: active ? 'text.primary' : 'text.secondary',
              bgcolor: active ? 'action.selected' : 'transparent',
              textDecoration: 'none',
              typography: 'body2',
              fontWeight: active ? 720 : 620,
              whiteSpace: 'nowrap',
              ...LAPTOP_LINK_SX,
              '&::after': active ? {
                position: 'absolute',
                right: 10,
                bottom: -1,
                left: 10,
                height: 2,
                borderRadius: 2,
                content: '""',
                backgroundColor: 'primary.main',
              } : undefined,
              '&:hover': {
                color: 'text.primary',
                bgcolor: 'action.hover',
              },
            }}
          >
            <Icon fontSize="small" sx={{ color: active ? 'primary.main' : 'text.secondary' }} />
            {t(item.label)}
          </Box>
        );
      })}
    </>
  );
}

/**
 * #398: while a conversation is open, surface its canonical magic link
 * (`/chat?conversation=<id>`) directly in the navbar so it can be copied or
 * shared without hunting for the row in chat history. The URL is the single
 * source of truth (`Chat` keeps it in sync with the selected conversation), and
 * link building/encoding/clipboard handling stays inside the shared
 * `CopyLinkButton`.
 *
 * `useSearchParams()` opts its component into client-side rendering, so it is
 * isolated in this small child behind a `<Suspense>` boundary instead of
 * dragging the whole AppBar with it.
 */
function CurrentChatLinkButton() {
  const { t } = useI18n();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const conversationId = (searchParams?.get('conversation') ?? '').trim();

  // Only on the chat route, and only when a conversation is actually selected:
  // plain `/chat` or an empty parameter must not expose a stale link.
  if (pathname !== '/chat' || !conversationId) return null;

  return (
    <CopyLinkButton
      target={{ kind: 'conversation', id: conversationId }}
      label={t('nav.copyChatLink')}
      size="medium"
      sx={{
        color: 'inherit',
        border: 1,
        borderColor: 'divider',
      }}
    />
  );
}

export default function Navigation() {
  const { toggleTheme, isDarkMode } = useTheme();
  const { t } = useI18n();
  const pathname = usePathname();
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const isCompact = useMediaQuery(COMPACT_NAVIGATION_QUERY);

  log.debug(`Rendering Navigation component with pathname: ${pathname}`);


  const activeNavGroup = navItems.find(
    (item): item is NavGroup =>
      item.type === 'group' && item.children.some((child) => isActive(child, pathname))
  );
  const activeSubtab =
    activeNavGroup?.children.find((child) => isActive(child, pathname))?.path ?? false;
  const hasActiveNavGroup = Boolean(activeNavGroup);
  // Subnav order: stable sections, the Experimental menu before Help, then the rest.
  const experimentalChildren = activeNavGroup?.children.filter((child) => child.experimental) ?? [];
  const activeExperimental = experimentalChildren.find((child) => isActive(child, pathname));
  const subnavTabs: Array<NavLink | typeof EXPERIMENTAL_TAB> = [];
  for (const child of activeNavGroup?.children.filter((entry) => !entry.experimental) ?? []) {
    if (child.path === HELP_PATH && experimentalChildren.length > 0) subnavTabs.push(EXPERIMENTAL_TAB);
    subnavTabs.push(child);
  }
  if (experimentalChildren.length > 0 && !subnavTabs.includes(EXPERIMENTAL_TAB)) subnavTabs.push(EXPERIMENTAL_TAB);
  const [experimentalAnchor, setExperimentalAnchor] = useState<HTMLElement | null>(null);
  const [helpAnchor, setHelpAnchor] = useState<HTMLElement | null>(null);
  const { startTour } = useTour();

  useEffect(() => {
    document.documentElement.classList.toggle('has-app-subnav', hasActiveNavGroup);
    return () => document.documentElement.classList.remove('has-app-subnav');
  }, [hasActiveNavGroup]);

  const handleNavClick = (href: string) => (event: React.MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    if (interceptNavigation(() => router.push(href))) {
      event.preventDefault();
    }
  };

  const handleDrawerNavClick = (href: string) => (event: React.MouseEvent) => {
    setDrawerOpen(false);
    handleNavClick(href)(event);
  };

  const handleDrawerEntered = () => {
    const paper = drawerRef.current;
    const active = paper?.ownerDocument.activeElement;
    // Opening from an edited/resizeable page can leave focus on the hidden
    // trigger until the Slide is visible. Move only background focus, keeping
    // a user's focus inside this drawer or another dialog where they put it.
    if (paper && active && !paper.contains(active)
      && (active === paper.ownerDocument.body || active.closest('[aria-hidden="true"]'))) {
      paper.focus();
    }
  };

  const handleNewChat = () => {
    setDrawerOpen(false);
    const token = createQuickActionToken();
    if (pathname === '/chat') {
      emitNewChatRequest(token);
      return;
    }

    const href = newChatPath(token);
    if (!interceptNavigation(() => router.push(href))) router.push(href);
  };

  return (
    <>
    <AppBar position="sticky" color="default" elevation={0} data-app-navigation>
      <Toolbar
        data-app-navigation-toolbar
        sx={{
          gap: { xs: 0.5, sm: 1 },
          px: { xs: 1, sm: 1.5 },
          minHeight: 'var(--app-bar-height) !important',
        }}
      >
        {isCompact && (
          <IconButton
            color="inherit"
            aria-label={t('nav.openMenu')}
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            aria-controls="app-navigation-drawer"
            onClick={() => setDrawerOpen(true)}
            sx={{ border: 1, borderColor: 'divider' }}
          >
            <MenuRounded />
          </IconButton>
        )}

        <Box
          component={Link}
          className="living-watershed-brand"
          href="/"
          onClick={handleNavClick('/')}
          aria-label={t('nav.homeAria')}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.9,
            minWidth: 30,
            minHeight: 30,
            flexShrink: 0,
            mr: { xs: 0, xl: 0.75 },
            color: 'text.primary',
            textDecoration: 'none',
          }}
        >
          <Box
            className="living-watershed-brand-mark"
            data-app-brand-mark
            aria-hidden="true"
            sx={{
              position: 'relative',
              display: 'grid',
              width: 28,
              height: 28,
              placeItems: 'center',
              overflow: 'hidden',
              border: '1px solid',
              borderColor: 'primary.main',
              borderRadius: 1,
              color: 'primary.contrastText',
              backgroundColor: 'primary.main',
              fontWeight: 850,
              letterSpacing: '-0.06em',
            }}
          >
            <Box component="span" sx={{ zIndex: 1 }}>F</Box>
          </Box>
          <Box
            data-app-brand-copy
            sx={{ display: { xs: 'none', sm: 'block' }, lineHeight: 1, '@media (min-width:1200px) and (max-width:1439px)': { display: 'none' } }}
          >
            <Typography variant="subtitle2" title={t('nav.tagline')} sx={{ fontWeight: 800, letterSpacing: '-0.04em' }}>
              FLUJO.COM.CO
            </Typography>
          </Box>
        </Box>

        {!isCompact && (
          <Box
            component="nav"
            aria-label={t('nav.primaryAria')}
            sx={{
              display: 'flex',
              flex: 1,
              alignItems: 'center',
              gap: 0.3,
              minWidth: 0,
              overflowX: 'auto',
            }}
          >
            <NavigationEntries
              items={navItems}
              pathname={pathname}
              onNavigate={handleNavClick}
            />
          </Box>
        )}

        {isCompact && <Box sx={{ flex: 1 }} />}

        {/* The chat link adds a sixth action. Keep each control's hit area and
            use smaller gaps on phones so the whole row fits at 320px. */}
        <Stack direction="row" spacing={{ xs: 0.25, sm: 0.5 }} sx={{ alignItems: "center", '& .MuiIconButton-root': { width: 32, height: 32 } }}>
          {/* The workspace menu owns namespace selection and management. It is
              always visible so a single-workspace install can create another. */}
          {!isCompact && <WorkspaceTabs />}

          <Tooltip title={t('nav.newChat')}>
            <IconButton
              onClick={handleNewChat}
              color="inherit"
              aria-label={t('nav.newChat')}
              data-app-new-chat
              sx={{ border: 1, borderColor: 'divider' }}
            >
              <AddCommentRounded fontSize="small" />
            </IconButton>
          </Tooltip>

          {/* Rendered in this shared action cluster so it is present in both the
              desktop and the compact/mobile navbar. */}
          <Suspense fallback={null}>
            <CurrentChatLinkButton />
          </Suspense>

          <AskFlujoButton />

          <LanguageMenu />

          <BugReportButton variant="icon" />

          <Tooltip title={isDarkMode ? t('nav.lightMode') : t('nav.darkMode')}>
            <IconButton
              onClick={() => {
                log.debug(`Theme toggle clicked, current mode: ${isDarkMode ? 'dark' : 'light'}`);
                toggleTheme();
              }}
              color="inherit"
              aria-label={isDarkMode ? t('nav.lightMode') : t('nav.darkMode')}
              sx={{ border: 1, borderColor: 'divider' }}
            >
              {isDarkMode ? <Brightness7Rounded fontSize="small" /> : <Brightness4Rounded fontSize="small" />}
            </IconButton>
          </Tooltip>
        </Stack>
      </Toolbar>

      {activeNavGroup && (
        <Box
          data-app-subnav
          sx={{
            display: { xs: 'none', md: 'flex' },
            // 'safe' centering: a group wider than the window must never push its
            // first sections off-screen where they cannot be reached (#1320).
            justifyContent: 'safe center',
            minWidth: 0,
            minHeight: 'var(--subnav-height)',
            borderTop: 1,
            borderColor: 'divider',
            backgroundColor: 'background.paper',
          }}
        >
          <Tabs
            value={activeExperimental ? EXPERIMENTAL_TAB : activeSubtab}
            variant="scrollable"
            scrollButtons="auto"
            aria-label={t('nav.groupSections', { group: t(activeNavGroup.label) })}
            sx={{ minHeight: 'var(--subnav-height)', minWidth: 0, maxWidth: '100%' }}
          >
            {subnavTabs.map((child) => {
              if (child === EXPERIMENTAL_TAB) {
                return (
                  <Tab
                    key={EXPERIMENTAL_TAB}
                    value={EXPERIMENTAL_TAB}
                    icon={<ScienceRounded fontSize="small" />}
                    iconPosition="start"
                    label={activeExperimental ? `${t('nav.experimental')} · ${t(activeExperimental.label)}` : t('nav.experimental')}
                    aria-haspopup="menu"
                    aria-expanded={Boolean(experimentalAnchor)}
                    onClick={(event) => setExperimentalAnchor(event.currentTarget)}
                    sx={{ minHeight: 'var(--subnav-height)', py: 0 }}
                  />
                );
              }
              const Icon = child.icon;
              if (child.path === HELP_PATH) {
                return (
                  <Tab
                    key={child.path}
                    value={child.path}
                    icon={<Icon fontSize="small" />}
                    iconPosition="start"
                    label={t(child.label)}
                    data-tour={child.tour}
                    aria-haspopup="menu"
                    aria-expanded={Boolean(helpAnchor)}
                    onClick={(event) => setHelpAnchor(event.currentTarget)}
                    sx={{ minHeight: 'var(--subnav-height)', py: 0 }}
                  />
                );
              }
              return (
                <Tab
                  key={child.path}
                  component={Link}
                  href={child.path}
                  aria-current={child.path === activeSubtab ? 'page' : undefined}
                  value={child.path}
                  icon={<Icon fontSize="small" />}
                  iconPosition="start"
                  label={t(child.label)}
                  data-tour={child.tour}
                  onClick={handleNavClick(child.path)}
                  sx={{ minHeight: 'var(--subnav-height)', py: 0 }}
                />
              );
            })}
          </Tabs>
          <Menu
            anchorEl={experimentalAnchor}
            open={Boolean(experimentalAnchor)}
            onClose={() => setExperimentalAnchor(null)}
            slotProps={{ list: { 'aria-label': t('nav.experimental') } }}
          >
            {experimentalChildren.map((child) => {
              const Icon = child.icon;
              return (
                <MenuItem
                  key={child.path}
                  component={Link}
                  href={child.path}
                  selected={isActive(child, pathname)}
                  data-tour={child.tour}
                  onClick={(event: React.MouseEvent) => { setExperimentalAnchor(null); handleNavClick(child.path)(event); }}
                  sx={{ pl: child.parent ? 5 : 2 }}
                >
                  <ListItemIcon><Icon fontSize="small" /></ListItemIcon>
                  <ListItemText primary={t(child.label)} />
                </MenuItem>
              );
            })}
          </Menu>
          <Menu
            anchorEl={helpAnchor}
            open={Boolean(helpAnchor)}
            onClose={() => setHelpAnchor(null)}
            slotProps={{ list: { 'aria-label': t('nav.help') } }}
          >
            <MenuItem
              component={Link}
              href={HELP_PATH}
              selected={pathname === HELP_PATH}
              onClick={(event: React.MouseEvent) => { setHelpAnchor(null); handleNavClick(HELP_PATH)(event); }}
            >
              <ListItemIcon><MenuBookRounded fontSize="small" /></ListItemIcon>
              <ListItemText primary={t('nav.helpApi')} />
            </MenuItem>
            <MenuItem onClick={() => { setHelpAnchor(null); startTour(); }}>
              <ListItemIcon><SchoolRounded fontSize="small" /></ListItemIcon>
              <ListItemText primary={t('nav.helpTutorials')} />
            </MenuItem>
            <ListSubheader>{t('nav.helpPages')}</ListSubheader>
            {PAGE_HELP.map((page) => (
              <MenuItem
                key={page.doc}
                component="a"
                href={`${DOCS_BASE}${page.doc}`}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setHelpAnchor(null)}
                sx={{ pl: 4 }}
              >
                <ListItemText primary={t(page.label)} />
                <OpenInNewRounded fontSize="inherit" sx={{ ml: 1, color: 'text.secondary' }} />
              </MenuItem>
            ))}
          </Menu>
        </Box>
      )}

      <Drawer
        anchor="left"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        ModalProps={{ keepMounted: true }}
        slotProps={{ paper: {
          ref: drawerRef,
          tabIndex: -1,
          id: 'app-navigation-drawer',
          role: 'dialog',
          'aria-modal': true,
          'aria-label': t('nav.primaryAria'),
          sx: {
            display: 'flex',
            flexDirection: 'column',
            width: { xs: 'min(88vw, 340px)', sm: 340 },
            p: 1,
            borderRight: 1,
            borderColor: 'divider',
            backgroundColor: 'background.paper',
            backgroundImage: 'none',
            boxShadow: 4,
          },
        },
          transition: { onEntered: handleDrawerEntered },
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 1, py: 1.2 }}>
          <Box
            component={Link}
            className="living-watershed-brand"
            href="/"
            onClick={handleDrawerNavClick('/')}
            sx={{ display: 'flex', alignItems: 'center', gap: 1.2, color: 'text.primary', textDecoration: 'none' }}
          >
            <Box
              className="living-watershed-brand-mark"
              sx={{
                display: 'grid',
                width: 38,
                height: 38,
                placeItems: 'center',
                borderRadius: 1.5,
                color: 'primary.contrastText',
                backgroundColor: 'primary.main',
                fontWeight: 850,
              }}
            >
              F
            </Box>
            <Box>
              <Typography sx={{ fontWeight: 800, lineHeight: 1 }}>FLUJO.COM.CO</Typography>
              <Typography variant="caption" color="text.secondary">{t('nav.tagline')}</Typography>
            </Box>
          </Box>
          <IconButton aria-label={t('nav.closeMenu')} onClick={() => setDrawerOpen(false)}>
            <CloseRounded />
          </IconButton>
        </Box>

        <Box sx={{ mx: 1, mb: 1.4, p: 1.2, border: 1, borderColor: 'divider', borderRadius: 3, bgcolor: 'action.hover' }}>
          <Stack direction="row" sx={{ alignItems: "center" }} spacing={1}>
            <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'success.main' }} />
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {t('nav.privateWorkspace')}
            </Typography>
          </Stack>
        </Box>

        {/* Compact navigation gets the same workspace management menu. */}
        <WorkspaceTabs variant="drawer" onSwitch={() => setDrawerOpen(false)} />

        <List disablePadding sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          <ListItemButton onClick={handleNewChat} sx={{ mx: 1, mb: 0.5, pl: 1.5, minHeight: 48 }}>
            <ListItemIcon sx={{ minWidth: 38, color: 'text.secondary' }}><AddCommentRounded fontSize="small" /></ListItemIcon>
            <ListItemText primary={t('nav.newChat')} />
          </ListItemButton>
          <NavigationEntries
            items={navItems}
            pathname={pathname}
            mobile
            onNavigate={handleDrawerNavClick}
            onStartTour={() => { setDrawerOpen(false); startTour(); }}
          />
        </List>

      </Drawer>
    </AppBar>
    </>
  );
}
