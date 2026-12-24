"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogActions,
  Button,
  Box,
  List,
  ListItemButton,
  ListItemText,
  Typography,
  CircularProgress,
  Divider,
  Chip,
} from '@mui/material';
import RestoreIcon from '@mui/icons-material/Restore';
import { Flow } from '@/shared/types/flow';
import { flowService, FlowVersionSummary } from '@/frontend/services/flow';
import { FlowPreview } from '../FlowPreview';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';

const log = createLogger('components/flow/FlowBuilder/Modals/FlowVersionHistoryDialog');

interface FlowVersionHistoryDialogProps {
  open: boolean;
  flowId?: string;
  onClose: () => void;
  /**
   * Stage the chosen version's definition onto the builder canvas as an
   * unsaved, undoable change. Nothing is persisted until the user hits Save.
   */
  onRestore: (flow: Flow) => void;
}

const FlowVersionHistoryDialog: React.FC<FlowVersionHistoryDialogProps> = ({
  open,
  flowId,
  onClose,
  onRestore,
}) => {
  const { t, tp, formatDate } = useI18n();
  const [loadingList, setLoadingList] = useState(false);
  const [versions, setVersions] = useState<FlowVersionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewFlow, setPreviewFlow] = useState<Flow | null>(null);
  const wantedVersionRef = useRef<string | null>(null);

  // Load the version list whenever the dialog opens for a saved flow.
  const listKey = open && flowId ? flowId : null;
  const [listedFor, setListedFor] = useState<string | null>(null);
  if (listKey !== listedFor) {
    setListedFor(listKey);
    if (listKey) {
      setLoadingList(true);
      setVersions([]);
      setSelectedId(null);
      setPreviewFlow(null);
      setLoadingPreview(false);
    }
  }
  useEffect(() => {
    wantedVersionRef.current = null;
    if (!open || !flowId) return;
    let cancelled = false;
    flowService
      .listFlowVersions(flowId)
      .then((list) => {
        if (cancelled) return;
        setVersions(list);
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, flowId]);

  // Load the full definition for the selected version to preview it.
  const handleSelect = useCallback(
    (versionId: string) => {
      if (!flowId) return;
      wantedVersionRef.current = versionId;
      setSelectedId(versionId);
      setLoadingPreview(true);
      setPreviewFlow(null);
      flowService
        .getFlowVersion(flowId, versionId)
        .then((record) => {
          if (wantedVersionRef.current !== versionId) return;
          if (record) {
            setPreviewFlow(record.flow);
          } else {
            log.warn(`Version ${versionId} could not be loaded (pruned?)`);
          }
        })
        .finally(() => {
          if (wantedVersionRef.current === versionId) setLoadingPreview(false);
        });
    },
    [flowId]
  );

  const handleRestore = useCallback(() => {
    if (previewFlow) {
      onRestore(previewFlow);
    }
  }, [previewFlow, onRestore]);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth>
      <DialogHeaderActions title={t('flows.history.title')} onClose={onClose} />
      <DialogContent dividers sx={{ p: 0 }}>
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, height: '65vh' }}>
          {/* Version list */}
          <Box sx={{
            width: { xs: '100%', sm: 300 },
            maxHeight: { xs: '40%', sm: 'none' },
            flexShrink: 0,
            borderRight: { xs: 0, sm: 1 },
            borderBottom: { xs: 1, sm: 0 },
            borderColor: 'divider',
            overflowY: 'auto',
          }}>
            {loadingList ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                <CircularProgress size={28} />
              </Box>
            ) : versions.length === 0 ? (
              <Box sx={{ p: 3 }}>
                <Typography variant="body2" color="text.secondary">
                  {t('flows.history.empty')}
                </Typography>
              </Box>
            ) : (
              <List disablePadding>
                {versions.map((v, index) => (
                  <React.Fragment key={v.versionId}>
                    <ListItemButton
                      selected={v.versionId === selectedId}
                      onClick={() => handleSelect(v.versionId)}
                    >
                      <ListItemText
                        primary={
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                            <Typography variant="body2">
                              {formatDate(v.savedAt, { dateStyle: 'medium', timeStyle: 'short' })}
                            </Typography>
                            {index === 0 && <Chip label={t('flows.history.mostRecent')} size="small" />}
                          </Box>
                        }
                        secondary={[
                          tp('flows.history.node', v.nodeCount),
                          tp('flows.history.edge', v.edgeCount),
                          ...(v.changedBy ? [t('flows.history.savedBy', { name: v.changedBy.name })] : []),
                        ].join(' · ')}
                      />
                    </ListItemButton>
                    <Divider component="li" />
                  </React.Fragment>
                ))}
              </List>
            )}
          </Box>

          {/* Preview */}
          <Box sx={{ flex: 1, position: 'relative', minWidth: 0, minHeight: 0 }}>
            {loadingPreview ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
                <CircularProgress size={32} />
              </Box>
            ) : previewFlow ? (
              <FlowPreview flow={previewFlow} />
            ) : (
              <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', p: 4 }}>
                <Typography variant="body2" color="text.secondary" align="center">
                  {versions.length === 0
                    ? t('flows.history.afterSave')
                    : t('flows.history.select')}
                </Typography>
              </Box>
            )}
          </Box>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.close')}</Button>
        <Button
          variant="contained"
          color="primary"
          startIcon={<RestoreIcon />}
          onClick={handleRestore}
          disabled={!previewFlow}
        >
          {t('flows.history.restore')}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default FlowVersionHistoryDialog;
