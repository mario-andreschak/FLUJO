'use client';

import React, { useState, useEffect } from 'react';
import { ServerModalProps, type ServerSetupTab, type TabHandoff } from './types';
import { MCPServerConfig } from '@/utils/mcp/';
import GitHubTab from './tabs/GitHubTab';
import ConfigureTab from './tabs/ConfigureTab';
import MarketplaceTab from './tabs/MarketplaceTab';
import SpotlightTab from './tabs/SpotlightTab';
import ReferenceServersTab from './tabs/ReferenceServersTab';
import RemoteTab from './tabs/RemoteTab';
import { getSelectedWorkspace, onWorkspaceChanged } from '@/frontend/utils/workspaceSelection';
import {
  Button,
  Dialog,
  DialogContent,
  Tabs,
  Tab,
  Box,
  useMediaQuery,
  useTheme
} from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import EditingNotice from '@/frontend/components/shared/sharedEditing/EditingNotice';
import ChangeHistoryDialog from '@/frontend/components/shared/sharedEditing/ChangeHistoryDialog';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';

const ServerModal: React.FC<ServerModalProps> = ({
  isOpen,
  onClose,
  onAdd,
  initialConfig,
  initialTab = 'spotlight',
  onUpdate,
  onRestartAfterUpdate,
  onSaveAndAuthenticate,
  onReload,
}) => {
  const { t } = useI18n();
  // Multi-user mode (#575): "Anna is editing" notes and who changed what while
  // editing an existing server. Both stay off (no request) while it is off.
  const editLease = useEditLease('mcp-server', initialConfig?.name, isOpen && Boolean(initialConfig));
  const [changeHistoryOpen, setChangeHistoryOpen] = useState(false);
  const theme = useTheme();
  // Phones get the whole viewport: the desktop 95vw shell leaves the six setup
  // tabs and the configure form unusable at phone widths (#394).
  const isPhoneLayout = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const [activeTab, setActiveTab] = useState<ServerSetupTab>(initialTab);
  const [marketplaceVisited, setMarketplaceVisited] = useState(false);
  const [workspace, setWorkspace] = useState(getSelectedWorkspace);
  
  // The single source→sink message (#392). Every inbound tab prop below is
  // derived from it, so adding a new handoff never adds a prop to all six tabs.
  const [handoff, setHandoff] = useState<TabHandoff | null>(null);
  // Bumped on every handoff so the configure tab can re-arm its auto-run guard:
  // installing the same server twice in a row must test-run both times.
  const [handoffId, setHandoffId] = useState<number>(0);

  const parsedConfig: MCPServerConfig | null = handoff?.to === 'configure' ? handoff.config : null;
  const autoTestRun = handoff?.to === 'configure' && Boolean(handoff.autoTestRun);
  const githubPrefillUrl = handoff?.to === 'github' ? handoff.repoUrl : '';

  const handleHandoff = (next: TabHandoff) => {
    setHandoff(next);
    setHandoffId(id => id + 1);
    setActiveTab(next.to === 'github' ? 'github' : 'configure');
  };
  
  useEffect(() => onWorkspaceChanged(() => {
    setWorkspace(getSelectedWorkspace());
    setMarketplaceVisited(false);
    setHandoff(null);
    setActiveTab(initialTab);
  }), [initialTab]);

  // Each wizard route opens the existing setup experience at the relevant
  // destination. Re-apply it on open so a previous visit never leaks through.
  const applyOpening = () => {
    if (isOpen && !initialConfig) setActiveTab(initialTab);
    if (!isOpen) {
      setMarketplaceVisited(false);
      setHandoff(null);
    }
  };
  useResetOnChange(isOpen, applyOpening);
  useResetOnChange(initialTab, applyOpening);
  useResetOnChange(initialConfig, applyOpening);

  // Preserve only read-only discovery state during this modal session. Other
  // setup tabs can start processes, so their existing unmount lifecycle remains.
  if (isOpen && !initialConfig && activeTab === 'marketplace' && !marketplaceVisited) setMarketplaceVisited(true);
  
  const handleTabChange = (event: React.SyntheticEvent, newValue: ServerSetupTab) => {
    // A manual tab change is not a handoff — don't re-trigger the auto run or
    // keep a stale GitHub-URL prefill around. The configured draft itself is
    // deliberately kept, so switching tabs never discards work in progress.
    setHandoff(prev => {
      if (!prev) return prev;
      if (prev.to === 'github') return null;
      return prev.autoTestRun ? { ...prev, autoTestRun: false } : prev;
    });
    setActiveTab(newValue);
  };

  // Handle close with state reset
  const handleClose = () => {
    // Drop the handoff (and with it the parsed config / auto-run / prefill)
    setHandoff(null);
    setMarketplaceVisited(false);
    // Reset to default tab
    setActiveTab('spotlight');
    // Call the original onClose
    onClose();
  };

  return (
    <Dialog 
      open={isOpen} 
      onClose={handleClose}
      maxWidth="xl"
      fullWidth
      fullScreen={isPhoneLayout}
      slotProps={{ paper: {
        // The desktop sizing must not fight `fullScreen`, so it is only applied
        // above the phone breakpoint.
        sx: isPhoneLayout
          ? {
              width: '100%',
              maxWidth: '100%',
              height: '100%',
              maxHeight: '100%',
              m: 0,
            }
          : {
              width: '95vw',
              maxWidth: '95vw',
              maxHeight: '95vh',
              height: 'auto',
            }
      } }}
    >
      <DialogHeaderActions
        title={initialConfig
          ? t('mcp.modal.editTitle', { name: initialConfig.shownName ?? initialConfig.name })
          : t('mcp.modal.addTitle')}
        onClose={handleClose}
      />

      <DialogContent sx={{ p: 0, scrollPaddingBottom: '88px' }}>
        {/* Only show tabs in creation mode, not in edit mode */}
        {!initialConfig ? (
          <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
            <Tabs 
              value={activeTab} 
              onChange={handleTabChange}
              aria-label={t('mcp.modal.tabsAria')}
              variant="scrollable"
              scrollButtons="auto"
              allowScrollButtonsMobile
              sx={{ px: { xs: 1, sm: 2 } }}
            >
              <Tab label={t('mcp.modal.spotlight')} value="spotlight" />
              <Tab data-tour="mcp-marketplace-tab" label={t('mcp.modal.marketplace')} value="marketplace" />
              <Tab label={t('mcp.modal.github')} value="github" />
              <Tab label={t('mcp.modal.local')} value="configure" />
              <Tab label={t('mcp.modal.remote')} value="remote" />
              <Tab label={t('mcp.modal.reference')} value="reference" />
            </Tabs>
          </Box>
        ) : null}

        <Box key={workspace} sx={{ p: { xs: 2, sm: 3 } }}>
          {!initialConfig && isOpen && (marketplaceVisited || activeTab === 'marketplace') && (
            <Box hidden={activeTab !== 'marketplace'} inert={activeTab !== 'marketplace'}>
              <MarketplaceTab active={activeTab === 'marketplace'} onAdd={onAdd} onClose={handleClose} onHandoff={handleHandoff} />
            </Box>
          )}
          {/* Render the active tab or the edit form */}
          {initialConfig && editLease.enabled && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mb: 2 }}>
              <EditingNotice others={editLease.others} />
              <Box>
                <Button size="small" onClick={() => setChangeHistoryOpen(true)}>{t('common.whoChangedWhat')}</Button>
              </Box>
            </Box>
          )}
          {initialConfig ? (
            <ConfigureTab
              initialConfig={initialConfig}
              onAdd={onAdd}
              onUpdate={onUpdate}
              onClose={onClose}
              onRestartAfterUpdate={onRestartAfterUpdate}
              onSaveAndAuthenticate={onSaveAndAuthenticate}
            />
          ) : activeTab === 'spotlight' ? (
            <SpotlightTab onAdd={onAdd} onClose={onClose} onHandoff={handleHandoff} />
          ) : activeTab === 'marketplace' ? null : activeTab === 'github' ? (
            <GitHubTab
              onAdd={onAdd}
              onClose={onClose}
              onHandoff={handleHandoff}
              initialGitHubUrl={githubPrefillUrl}
            />
          ) : activeTab === 'configure' ? (
            <ConfigureTab
              initialConfig={parsedConfig}
              onAdd={onAdd}
              onClose={onClose}
              autoTestRun={autoTestRun}
              handoffId={handoffId}
              onSaveAndAuthenticate={onSaveAndAuthenticate}
            />
          ) : activeTab === 'remote' ? (
            <RemoteTab onAdd={onAdd} onClose={onClose} onHandoff={handleHandoff} />
          ) : (
            <ReferenceServersTab onAdd={onAdd} onClose={onClose} onHandoff={handleHandoff} />
          )}
        </Box>
      </DialogContent>
      {initialConfig && editLease.enabled && (
        <ChangeHistoryDialog
          open={changeHistoryOpen}
          kind="mcp-server"
          itemId={initialConfig.name}
          onClose={() => setChangeHistoryOpen(false)}
          onRestored={() => {
            // The open form still shows the replaced settings; close it and show the list again.
            setChangeHistoryOpen(false);
            void onReload?.();
            onClose();
          }}
        />
      )}
    </Dialog>
  );
};

export default ServerModal;
