"use client";

import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Box, CircularProgress, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import HandymanIcon from '@mui/icons-material/Handyman';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded';
import { mcpService } from '@/frontend/services/mcp';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ToolCallPair } from './toolCallPairing';
import {
  buildToolUseGroups,
  type McpToolCatalog,
  type McpToolMetadata,
  type ResolvedToolCall,
  type ToolCallStatus,
} from './toolUseGrouping';

const CATALOG_CACHE_TTL_MS = 60_000;
const MAX_CACHED_SERVERS = 64;

interface CachedServerTools {
  tools: ReadonlyArray<McpToolMetadata>;
  fetchedAt: number;
}

class McpToolCatalogStore {
  private entries = new Map<string, CachedServerTools>();
  private inFlight = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();
  private snapshot: McpToolCatalog = {};

  getSnapshot = (): McpToolCatalog => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  ensureServers(serverNames: readonly string[]): void {
    const now = Date.now();
    for (const rawName of serverNames) {
      const serverName = rawName.trim();
      if (!serverName) continue;
      const existing = this.entries.get(serverName);
      if (existing && now - existing.fetchedAt < CATALOG_CACHE_TTL_MS) continue;
      if (this.inFlight.has(serverName)) continue;

      const request = mcpService
        .listServerTools(serverName)
        .then((result) => {
          if (result.error) return;
          this.entries.delete(serverName);
          this.entries.set(serverName, {
            tools: result.tools,
            fetchedAt: Date.now(),
          });
          while (this.entries.size > MAX_CACHED_SERVERS) {
            const oldest = this.entries.keys().next().value;
            if (oldest === undefined) break;
            this.entries.delete(oldest);
          }
          this.rebuildSnapshot();
          this.emit();
        })
        .catch(() => {
          // Transient errors are not cached so the next expansion retries cleanly.
        })
        .finally(() => {
          this.inFlight.delete(serverName);
        });

      this.inFlight.set(serverName, request);
    }
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
    this.snapshot = {};
    this.emit();
  }

  private rebuildSnapshot(): void {
    const next: Record<string, ReadonlyArray<McpToolMetadata>> = {};
    for (const [serverName, value] of this.entries.entries()) {
      next[serverName] = value.tools;
    }
    this.snapshot = next;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

const mcpToolCatalogStore = new McpToolCatalogStore();

export function resetMcpToolCatalogCacheForTests(): void {
  mcpToolCatalogStore.clear();
}

function useMcpToolCatalog(
  serverNames: readonly string[],
  enabled: boolean,
  overrideCatalog?: McpToolCatalog,
): McpToolCatalog {
  const storeCatalog = useSyncExternalStore(
    mcpToolCatalogStore.subscribe,
    mcpToolCatalogStore.getSnapshot,
    mcpToolCatalogStore.getSnapshot,
  );

  const missingServersKey = useMemo(() => {
    if (!enabled || serverNames.length === 0) return '';
    return serverNames
      .filter((name) => !overrideCatalog || !(name in overrideCatalog))
      .sort()
      .join('\u0000');
  }, [enabled, serverNames, overrideCatalog]);

  useEffect(() => {
    if (!missingServersKey) return;
    mcpToolCatalogStore.ensureServers(missingServersKey.split('\u0000'));
  }, [missingServersKey]);

  return useMemo(() => {
    if (!overrideCatalog) return storeCatalog;
    return { ...storeCatalog, ...overrideCatalog };
  }, [storeCatalog, overrideCatalog]);
}

function statusIcon(status: ToolCallStatus): React.ReactElement {
  if (status === 'pending') {
    return <CircularProgress size={13} thickness={6} sx={{ flexShrink: 0 }} />;
  }
  if (status === 'error') {
    return <ErrorOutlineIcon sx={{ fontSize: 15, color: 'error.main', flexShrink: 0 }} />;
  }
  return <CheckCircleOutlineIcon sx={{ fontSize: 15, color: 'success.main', flexShrink: 0 }} />;
}

const treeLineButtonSx = {
  appearance: 'none',
  WebkitAppearance: 'none',
  border: 0,
  background: 'none',
  m: 0,
  px: 0.75,
  py: 0.4,
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  gap: 0.75,
  textAlign: 'left',
  font: 'inherit',
  color: 'text.primary',
  borderRadius: 0.75,
  cursor: 'pointer',
  minWidth: 0,
  transition: 'background-color 120ms ease',
  '&:hover': {
    bgcolor: 'action.hover',
  },
  '&:focus-visible': {
    outline: '2px solid',
    outlineColor: 'primary.main',
    outlineOffset: 1,
  },
} as const;

const treeBranchItemSx = {
  position: 'relative',
  pl: 1.5,
  '&::before': {
    content: '""',
    position: 'absolute',
    left: 0,
    top: '14px',
    width: '10px',
    height: '1.5px',
    bgcolor: 'divider',
  },
} as const;

export interface ToolUseTreeProps<TMessage extends FlujoChatMessage = FlujoChatMessage> {
  pairs: readonly ToolCallPair<TMessage>[];
  messageId: string;
  defaultExpanded?: boolean;
  toolCatalog?: McpToolCatalog;
  pendingApprovalToolCallIds?: ReadonlySet<string>;
  renderDetails: (pair: ToolCallPair<TMessage>, resolved: ResolvedToolCall<TMessage>) => React.ReactNode;
}

export function ToolUseTree<TMessage extends FlujoChatMessage = FlujoChatMessage>({
  pairs,
  messageId,
  defaultExpanded = false,
  toolCatalog,
  pendingApprovalToolCallIds,
  renderDetails,
}: ToolUseTreeProps<TMessage>): React.ReactElement | null {
  const { t, tp } = useI18n();
  const [treeOpen, setTreeOpen] = useState(defaultExpanded);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [activeCallKey, setActiveCallKey] = useState<string | null>(null);

  const initialPass = useMemo(
    () => buildToolUseGroups(pairs, messageId, {
      catalog: toolCatalog,
      pendingApprovalToolCallIds,
    }),
    [pairs, messageId, toolCatalog, pendingApprovalToolCallIds],
  );

  const catalog = useMcpToolCatalog(
    initialPass.referencedServers,
    treeOpen,
    toolCatalog,
  );

  const {
    groups,
    pendingCount,
    errorCount,
    awaitingApprovalCount,
  } = useMemo(
    () => buildToolUseGroups(pairs, messageId, {
      catalog,
      pendingApprovalToolCallIds,
    }),
    [pairs, messageId, catalog, pendingApprovalToolCallIds],
  );

  const toggleGroup = useCallback((groupKey: string, groupCallKeys: readonly string[]) => {
    setOpenGroups((prev) => {
      const nextOpen = !prev[groupKey];
      if (!nextOpen) {
        setActiveCallKey((current) => (current && groupCallKeys.includes(current) ? null : current));
      }
      return { ...prev, [groupKey]: nextOpen };
    });
  }, []);

  const toggleCall = useCallback((callKey: string) => {
    setActiveCallKey((prev) => (prev === callKey ? null : callKey));
  }, []);

  if (pairs.length === 0) return null;

  const activePendingGroup = groups.find((group) => group.pendingCount > 0);
  const summaryLabel = tp('chat.messages.toolUsed', pairs.length);

  return (
    <Box data-testid="tool-use-tree">
      <Box
        component="button"
        type="button"
        aria-expanded={treeOpen}
        onClick={() => setTreeOpen((open) => !open)}
        sx={(theme) => ({
          ...treeLineButtonSx,
          px: 0.5,
          py: 0.35,
          color: 'text.secondary',
          '&:hover': {
            bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.12 : 0.06),
            color: 'text.primary',
          },
        })}
      >
        <ChevronRightRoundedIcon
          sx={{
            fontSize: 17,
            color: 'text.secondary',
            flexShrink: 0,
            transform: treeOpen ? 'rotate(90deg)' : 'rotate(0deg)',
            transition: 'transform 150ms ease',
          }}
        />
        {pendingCount > 0 ? (
          <CircularProgress size={13} thickness={6} sx={{ color: 'primary.main', flexShrink: 0 }} />
        ) : (
          <HandymanIcon sx={{ fontSize: 14, color: 'primary.main', flexShrink: 0 }} />
        )}
        <Typography component="span" variant="caption" sx={{ fontWeight: 600, color: 'inherit' }}>
          {summaryLabel}
        </Typography>

        {awaitingApprovalCount > 0 && (
          <Typography
            component="span"
            variant="caption"
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.35,
              color: 'warning.main',
              fontWeight: 600,
              ml: 0.5,
            }}
          >
            <WarningAmberRoundedIcon sx={{ fontSize: 14 }} />
            {t('chat.messages.toolAwaitingApproval')}
          </Typography>
        )}

        {awaitingApprovalCount === 0 && pendingCount > 0 && activePendingGroup && (
          <Typography
            component="span"
            variant="caption"
            color="text.secondary"
            sx={{
              ml: 0.5,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            · {activePendingGroup.label}…
          </Typography>
        )}

        {errorCount > 0 && (
          <Typography
            component="span"
            variant="caption"
            data-testid="tool-tree-error-summary"
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.35,
              color: 'error.main',
              fontWeight: 600,
              ml: 'auto',
              flexShrink: 0,
            }}
          >
            <ErrorOutlineIcon sx={{ fontSize: 14 }} />
            {tp('chat.messages.toolFailed', errorCount)}
          </Typography>
        )}
      </Box>

      {treeOpen && (
        <Box
          sx={{
            mt: 0.35,
            ml: 1.35,
            borderLeft: '1.5px solid',
            borderColor: 'divider',
            display: 'flex',
            flexDirection: 'column',
            gap: 0.2,
          }}
        >
          {groups.map((group) => {
            const isSingle = group.calls.length === 1;
            const singleCall = isSingle ? group.calls[0] : undefined;
            const isOpen = isSingle
              ? Boolean(singleCall && activeCallKey === singleCall.key)
              : Boolean(openGroups[group.groupKey]);
            const rowTitle = [
              group.serverName ? `${group.serverName} › ${group.toolName}` : group.toolName,
              group.mcpDescription && group.mcpDescription !== group.label ? group.mcpDescription : '',
            ].filter(Boolean).join(' — ');

            return (
              <Box key={group.groupKey} sx={treeBranchItemSx}>
                <Box
                  component="button"
                  type="button"
                  aria-expanded={isOpen}
                  data-tool-name={group.toolName}
                  data-tool-server={group.serverName ?? ''}
                  data-tool-status={group.status}
                  title={rowTitle}
                  onClick={() => {
                    if (singleCall) {
                      toggleCall(singleCall.key);
                    } else {
                      toggleGroup(group.groupKey, group.calls.map((call) => call.key));
                    }
                  }}
                  sx={(theme) => ({
                    ...treeLineButtonSx,
                    ...(isOpen && {
                      bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.1 : 0.05),
                    }),
                  })}
                >
                  <ChevronRightRoundedIcon
                    sx={{
                      fontSize: 16,
                      color: 'text.secondary',
                      flexShrink: 0,
                      transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                      transition: 'transform 150ms ease',
                    }}
                  />
                  {statusIcon(group.status)}
                  <Typography
                    component="span"
                    variant="body2"
                    sx={{
                      fontSize: '0.8125rem',
                      lineHeight: 1.35,
                      fontWeight: isOpen ? 600 : 500,
                      color: group.status === 'error' ? 'error.main' : 'text.primary',
                      minWidth: 0,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {group.label}
                  </Typography>

                  {!group.countEmbeddedInLabel && group.calls.length > 1 && (
                    <Typography
                      component="span"
                      variant="caption"
                      sx={{
                        px: 0.6,
                        py: 0.05,
                        borderRadius: 0.75,
                        bgcolor: 'action.selected',
                        color: 'text.secondary',
                        fontWeight: 600,
                        fontSize: '0.7rem',
                        flexShrink: 0,
                      }}
                    >
                      ×{group.calls.length}
                    </Typography>
                  )}

                  {singleCall?.itemHint && (
                    <Typography
                      component="span"
                      variant="caption"
                      color="text.secondary"
                      sx={{
                        fontFamily: 'monospace',
                        fontSize: '0.72rem',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        maxWidth: '42%',
                      }}
                    >
                      {singleCall.itemHint}
                    </Typography>
                  )}

                  {group.showServerBadge && group.serverName && (
                    <Typography
                      component="span"
                      variant="caption"
                      color="text.secondary"
                      sx={{
                        ml: 'auto',
                        px: 0.6,
                        py: 0.05,
                        borderRadius: 0.75,
                        border: '1px solid',
                        borderColor: 'divider',
                        fontSize: '0.68rem',
                        flexShrink: 0,
                      }}
                    >
                      {group.serverName}
                    </Typography>
                  )}

                  {!isSingle && group.errorCount > 0 && (
                    <Typography
                      component="span"
                      variant="caption"
                      sx={{
                        ml: group.showServerBadge && group.serverName ? 0.5 : 'auto',
                        color: 'error.main',
                        fontWeight: 600,
                        fontSize: '0.7rem',
                        flexShrink: 0,
                      }}
                    >
                      {tp('chat.messages.toolFailed', group.errorCount)}
                    </Typography>
                  )}
                </Box>

                {singleCall ? (
                  isOpen && (
                    <Box sx={{ pl: 1, pr: 0.25, pb: 0.5 }}>
                      {renderDetails(singleCall.pair, singleCall)}
                    </Box>
                  )
                ) : (
                  isOpen && (
                    <Box
                      sx={{
                        mt: 0.15,
                        ml: 1.5,
                        mb: 0.35,
                        borderLeft: '1.5px solid',
                        borderColor: 'divider',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 0.15,
                      }}
                    >
                      {group.calls.map((call, callIndex) => {
                        const isCallOpen = activeCallKey === call.key;
                        return (
                          <Box key={call.key} sx={treeBranchItemSx}>
                            <Box
                              component="button"
                              type="button"
                              aria-expanded={isCallOpen}
                              data-tool-call-id={call.pair.toolCall.id || ''}
                              data-tool-status={call.status}
                              onClick={() => toggleCall(call.key)}
                              sx={(theme) => ({
                                ...treeLineButtonSx,
                                py: 0.3,
                                ...(isCallOpen && {
                                  bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.1 : 0.05),
                                }),
                              })}
                            >
                              <ChevronRightRoundedIcon
                                sx={{
                                  fontSize: 15,
                                  color: 'text.secondary',
                                  flexShrink: 0,
                                  transform: isCallOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                                  transition: 'transform 150ms ease',
                                }}
                              />
                              {statusIcon(call.status)}
                              <Typography
                                component="span"
                                variant="caption"
                                sx={{
                                  fontWeight: isCallOpen ? 600 : 500,
                                  fontSize: '0.78rem',
                                  color: call.status === 'error' ? 'error.main' : 'text.primary',
                                  flexShrink: 0,
                                }}
                              >
                                {t('chat.messages.toolParamsResult')}
                              </Typography>
                              <Typography
                                component="span"
                                variant="caption"
                                color="text.secondary"
                                sx={{
                                  fontFamily: 'monospace',
                                  fontSize: '0.72rem',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {call.itemHint ?? `#${callIndex + 1}`}
                              </Typography>
                            </Box>
                            {isCallOpen && (
                              <Box sx={{ pl: 1, pr: 0.25, pb: 0.5 }}>
                                {renderDetails(call.pair, call)}
                              </Box>
                            )}
                          </Box>
                        );
                      })}
                    </Box>
                  )
                )}
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}

export default ToolUseTree;
