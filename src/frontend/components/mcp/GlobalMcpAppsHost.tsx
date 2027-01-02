'use client';

/**
 * Persistent, route-independent owner for MCP Apps started from Quick Actions.
 *
 * Apps mount inline first so an inline-only View still works. A View that
 * advertises `pip` is gracefully handed to the reused canvas dock; from then on
 * docking/fullscreen changes are CSS/protocol transitions on one stable host.
 * The component lives above route content in AppWrapper, so navigation never
 * reparents or destroys a running iframe.
 *
 * On a phone an app opens as a page of its own instead. On other pages one row with its name is left of it.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, IconButton, Tooltip } from '@mui/material';
import { usePathname } from 'next/navigation';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import KeyboardArrowUpRounded from '@mui/icons-material/KeyboardArrowUpRounded';

import DevCanvasDock, {
  type CanvasDockLayout,
} from '@/frontend/components/Chat/DevCanvasDock';
import { McpAppFrame } from '@/frontend/components/Chat/lazyDockedFrame';
import {
  canvasEntries,
  canvasKey,
  closeCanvasApp,
  emptyCanvasState,
  openCanvasApp,
  setActiveCanvasTab,
  type CanvasState,
} from '@/frontend/components/Chat/canvasState';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import {
  subscribeLaunchGlobalMcpApp,
  type GlobalMcpAppLaunchRequest,
} from '@/frontend/utils/quickActions';

const GLOBAL_SURFACE_ID = 'app-shell';
const EMPTY_LAYOUT: CanvasDockLayout = {
  placement: 'bottom',
  reservedWidth: 0,
  reservedHeight: 0,
};

interface InlineLaunch extends GlobalMcpAppLaunchRequest {
  key: string;
  openedAt: number;
}

const withoutKey = <T extends Record<string, unknown>>(value: T, key: string): T => {
  if (!(key in value)) return value;
  const next = { ...value };
  delete next[key];
  return next;
};

export default function GlobalMcpAppsHost() {
  const { t } = useI18n();
  const [canvasState, setCanvasState] = useState<CanvasState>(emptyCanvasState);
  const canvasStateRef = useRef(canvasState);
  const [inlineLaunches, setInlineLaunches] = useState<Record<string, InlineLaunch>>({});
  const inlineLaunchesRef = useRef(inlineLaunches);
  const isPhone = useIsSmallWindow();
  /** The app that has the window of a phone to itself. */
  const [pageKey, setPageKey] = useState<string>();
  const foldPage = useCallback(() => setPageKey(undefined), []);
  useResetOnChange(usePathname(), foldPage);
  const [layout, setLayout] = useState<CanvasDockLayout>(EMPTY_LAYOUT);
  const teardownsRef = useRef<Map<string, () => Promise<void>>>(new Map());
  const closingDockKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => { canvasStateRef.current = canvasState; }, [canvasState]);
  useEffect(() => { inlineLaunchesRef.current = inlineLaunches; }, [inlineLaunches]);

  const updateCanvas = useCallback((update: (state: CanvasState) => CanvasState) => {
    setCanvasState((current) => {
      const next = update(current);
      canvasStateRef.current = next;
      return next;
    });
  }, []);

  const launchInCanvas = useCallback((request: GlobalMcpAppLaunchRequest) => {
    updateCanvas((current) => {
      const key = canvasKey(request.serverName, request.uri);
      const existing = current.entries[key];
      // Re-selecting an already-running app is a focus operation. Preserve its
      // live iframe unless the user explicitly selected a different linked tool.
      if (existing && (
        request.toolName === undefined
        || request.toolName === existing.toolName
      )) return setActiveCanvasTab(current, key);
      return openCanvasApp(current, {
        serverName: request.serverName,
        name: request.name,
        uri: request.uri,
        toolName: request.toolName,
      });
    });
  }, [updateCanvas]);

  const handleLaunch = useCallback((request: GlobalMcpAppLaunchRequest) => {
    const key = canvasKey(request.serverName, request.uri);
    if (canvasStateRef.current.entries[key]) {
      launchInCanvas(request);
      return;
    }
    setPageKey(key);
    setInlineLaunches((current) => {
      const next = {
        ...current,
        [key]: { ...request, key, openedAt: Date.now() },
      };
      inlineLaunchesRef.current = next;
      return next;
    });
  }, [launchInCanvas]);

  useEffect(() => subscribeLaunchGlobalMcpApp(handleLaunch), [handleLaunch]);

  const removeInline = useCallback((key: string) => {
    setInlineLaunches((current) => {
      const next = withoutKey(current, key);
      inlineLaunchesRef.current = next;
      return next;
    });
  }, []);

  const closeInline = useCallback((key: string) => {
    const registered = teardownsRef.current.get(`inline:${key}`);
    if (registered) void registered().finally(() => removeInline(key));
    else removeInline(key);
  }, [removeInline]);

  const dockInline = useCallback((request: InlineLaunch) => {
    // McpAppFrame completes the old inline View's graceful teardown before it
    // calls this handoff. The fresh pip View is then mounted exactly once here.
    launchInCanvas(request);
    removeInline(request.key);
  }, [launchInCanvas, removeInline]);

  const closeDockTab = useCallback((key: string) => {
    if (closingDockKeysRef.current.has(key)) return;
    closingDockKeysRef.current.add(key);
    const registered = teardownsRef.current.get(`dock:${key}`);
    const finish = () => {
      closingDockKeysRef.current.delete(key);
      updateCanvas((current) => closeCanvasApp(current, key));
    };
    if (registered) void registered().finally(finish);
    else finish();
  }, [updateCanvas]);

  const closeAllDockApps = useCallback(() => {
    const keys = canvasStateRef.current.order.filter(
      (key) => !closingDockKeysRef.current.has(key),
    );
    if (keys.length === 0) return;
    keys.forEach((key) => closingDockKeysRef.current.add(key));
    const pending = keys.map((key) => teardownsRef.current.get(`dock:${key}`)?.() ?? Promise.resolve());
    void Promise.allSettled(pending).finally(() => {
      keys.forEach((key) => closingDockKeysRef.current.delete(key));
      updateCanvas((current) => keys.reduce(closeCanvasApp, current));
    });
  }, [updateCanvas]);

  const handleLayoutChange = useCallback((next: CanvasDockLayout) => {
    setLayout((current) => (
      current.placement === next.placement
      && current.reservedWidth === next.reservedWidth
      && current.reservedHeight === next.reservedHeight
        ? current
        : next
    ));
  }, []);

  // Reserve route content around the viewport-level dock without coupling any
  // individual page to MCP state. A collapsed rail deliberately reserves zero.
  useEffect(() => {
    const root = document.documentElement;
    const left = layout.placement === 'left' ? layout.reservedWidth : 0;
    const right = layout.placement === 'right' ? layout.reservedWidth : 0;
    const top = layout.placement === 'top' ? layout.reservedHeight : 0;
    const bottom = layout.placement === 'bottom' ? layout.reservedHeight : 0;
    root.style.setProperty('--global-mcp-dock-left', `${left}px`);
    root.style.setProperty('--global-mcp-dock-right', `${right}px`);
    root.style.setProperty('--global-mcp-dock-top', `${top}px`);
    root.style.setProperty('--global-mcp-dock-bottom', `${bottom}px`);
    return () => {
      root.style.removeProperty('--global-mcp-dock-left');
      root.style.removeProperty('--global-mcp-dock-right');
      root.style.removeProperty('--global-mcp-dock-top');
      root.style.removeProperty('--global-mcp-dock-bottom');
    };
  }, [layout]);

  useEffect(() => () => {
    for (const teardown of teardownsRef.current.values()) void teardown();
  }, []);

  const inlineEntries = Object.values(inlineLaunches)
    .sort((a, b) => a.openedAt - b.openedAt);

  return (
    <Box data-testid="global-mcp-app-host">
      {inlineEntries.length > 0 && (
        <Box
          data-testid="global-mcp-inline-launchers"
          sx={{
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
            p: isPhone ? 0 : 1,
            maxHeight: '50dvh',
            overflowY: 'auto',
            borderTop: 1,
            borderColor: 'divider',
          }}
        >
          {inlineEntries.map((entry) => (
            <Box
              key={entry.key}
              sx={{
                position: 'relative',
                minWidth: 0,
                ...(isPhone ? {} : { border: 1, borderColor: 'divider', borderRadius: 1 }),
              }}
            >
              <Box
                sx={{
                  display: isPhone && pageKey === entry.key ? 'none' : 'flex',
                  alignItems: 'center',
                  gap: 1,
                  px: 1,
                  py: 0.25,
                  ...(isPhone ? {} : { borderBottom: 1, borderColor: 'divider' }),
                }}
              >
                {isPhone
                  ? <QuietButton startIcon={<KeyboardArrowUpRounded />} onClick={() => setPageKey(entry.key)} sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-start' }}><CutText>{entry.name ?? entry.serverName}</CutText></QuietButton>
                  : <CutText variant="caption" sx={{ flex: 1 }}>{entry.name ?? entry.serverName}</CutText>}
                <Tooltip title={t('common.close')}>
                  <IconButton
                    size="small"
                    aria-label={t('common.close')}
                    onClick={() => closeInline(entry.key)}
                  >
                    <CloseRoundedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Box>
              <McpAppFrame
                serverName={entry.serverName}
                name={entry.name}
                uri={entry.uri}
                toolName={entry.toolName}
                ownerScopeId={`${GLOBAL_SURFACE_ID}:${entry.key}`}
                defaultExpanded
                autoDock={!isPhone}
                onRequestDock={isPhone ? undefined : () => dockInline(entry)}
                page={isPhone ? { isOpen: pageKey === entry.key, onFold: foldPage } : undefined}
                onRequestClose={() => closeInline(entry.key)}
                teardownRegistrationKey={`global-inline:${entry.key}`}
                onRegisterTeardown={(_registrationKey, callback) => {
                  const key = `inline:${entry.key}`;
                  if (callback) teardownsRef.current.set(key, callback);
                  else teardownsRef.current.delete(key);
                }}
              />
            </Box>
          ))}
        </Box>
      )}

      <DevCanvasDock
        persistenceId={GLOBAL_SURFACE_ID}
        appOwnerScopePrefix={GLOBAL_SURFACE_ID}
        viewportDocked
        entries={canvasEntries(canvasState)}
        activeKey={canvasState.activeKey}
        onSelectTab={(key) => updateCanvas((current) => setActiveCanvasTab(current, key))}
        onCloseTab={closeDockTab}
        onRegisterTeardown={(_ownerId, appKey, callback) => {
          const key = `dock:${appKey}`;
          if (callback) teardownsRef.current.set(key, callback);
          else teardownsRef.current.delete(key);
        }}
        onLayoutChange={handleLayoutChange}
        onCloseAll={closeAllDockApps}
      />
    </Box>
  );
}
