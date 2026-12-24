"use client";

import React, { useState, useRef, useEffect } from 'react';
import {
  Box,
  Typography,
  Button,
  Alert,
  FormGroup,
  FormControlLabel,
  Checkbox,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  CircularProgress,
  Paper,
  Divider,
} from '@mui/material';
import { createLogger } from '@/utils/logger';
import { StorageKey } from '@/shared/types/storage';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { UploadDiskFullError } from '@/frontend/utils/uploadInParts';
import type { TranslationKey } from '@/frontend/i18n';
import type { BackupJob } from '@/shared/types/backup';
import BackupJobs from './BackupJobs';
import PersonaRecoverySettings from './PersonaRecoverySettings';
import StorageUsageSettings from './StorageUsageSettings';
import CredentialTransferSettings from './CredentialTransferSettings';
import { restoreFile, useBackups } from './useBackups';

const log = createLogger('frontend/components/Settings/BackupSettings');

// Define backup options
interface BackupOption {
  key: string;
  labelKey: TranslationKey;
  descriptionKey: TranslationKey;
  storageKey?: StorageKey;
  isFolder?: boolean;
}

const backupOptions: BackupOption[] = [
  { key: 'models', labelKey: 'settings.backup.option.models', descriptionKey: 'settings.backup.option.modelsDescription', storageKey: StorageKey.MODELS },
  { key: 'mcpServers', labelKey: 'settings.backup.option.servers', descriptionKey: 'settings.backup.option.serversDescription', storageKey: StorageKey.MCP_SERVERS },
  { key: 'mcpServersFolder', labelKey: 'settings.backup.option.serverFiles', descriptionKey: 'settings.backup.option.serverFilesDescription', isFolder: true },
  { key: 'flows', labelKey: 'settings.backup.option.flows', descriptionKey: 'settings.backup.option.flowsDescription', storageKey: StorageKey.FLOWS },
  { key: 'chatHistory', labelKey: 'settings.backup.option.history', descriptionKey: 'settings.backup.option.historyDescription', storageKey: StorageKey.CHAT_HISTORY },
  { key: 'settings', labelKey: 'settings.backup.option.settings', descriptionKey: 'settings.backup.option.settingsDescription', storageKey: StorageKey.THEME },
  { key: 'globalEnvVars', labelKey: 'settings.backup.option.globals', descriptionKey: 'settings.backup.option.globalsDescription', storageKey: StorageKey.GLOBAL_ENV_VARS },
  { key: 'encryptionKey', labelKey: 'settings.backup.option.encryption', descriptionKey: 'settings.backup.option.encryptionDescription', storageKey: StorageKey.ENCRYPTION_KEY },
];

const ordinaryBackupOptions = backupOptions.filter(option => option.key !== 'encryptionKey' && option.key !== 'mcpServersFolder');

const optionNames = Object.fromEntries(backupOptions.map(({ key, labelKey }) => [key, labelKey]));

export default function BackupSettings() {
  const { t } = useI18n();
  const { backups, file, create, restoreKept, ask } = useBackups();
  const jobsRef = useRef<HTMLHeadingElement>(null);
  const restoreRef = useRef<HTMLHeadingElement>(null);
  const restoreButtonRef = useRef<HTMLButtonElement>(null);
  // State for selected options
  const [backupSelections, setBackupSelections] = useState<Record<string, boolean>>(
    ordinaryBackupOptions.reduce((acc, option) => ({ ...acc, [option.key]: true }), {})
  );
  const [restoreSelections, setRestoreSelections] = useState<Record<string, boolean>>(
    backupOptions.reduce((acc, option) => ({ ...acc, [option.key]: true }), {})
  );
  
  // State for file handling
  const [source, setSource] = useState<File | BackupJob | null>(null);
  
  // UI state
  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'info' | 'warning'; text: string; scope?: 'restore' } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);
  const restoringRef = useRef(false);
  const restoreMessageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (message?.scope === 'restore') restoreMessageRef.current?.focus();
  }, [message]);
  
  // Handle checkbox changes
  const handleBackupCheckboxChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setBackupSelections({
      ...backupSelections,
      [event.target.name]: event.target.checked,
    });
  };
  
  const handleRestoreCheckboxChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setRestoreSelections({
      ...restoreSelections,
      [event.target.name]: event.target.checked,
    });
  };
  
  // Handle file selection
  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (files && files.length > 0) {
      setSource(files[0]);
      event.target.value = '';
      setMessage(null);
    }
  };
  
  // Create backup
  const handleBackup = async () => {
    log.debug('Creating backup with selections:', backupSelections);
    setIsLoading(true);
    setMessage(null);
    
    try {
      // Get selected options
      const selectedOptions = Object.entries(backupSelections).filter(([key]) => key !== 'encryptionKey' && key !== 'mcpServersFolder')
        .filter(([_, selected]) => selected)
        .map(([key]) => key);
      
      if (selectedOptions.length === 0) {
        setMessage({
          type: 'error',
          text: t('settings.backup.selectOne'),
        });
        setIsLoading(false);
        return;
      }
      
      await create(selectedOptions);
      jobsRef.current?.focus();
    } catch (error) {
      log.error('Error creating backup:', error);
      setMessage({
        type: 'error',
        text: t(error instanceof UploadDiskFullError ? 'settings.backup.sendingDiskFull' : 'settings.backup.createFailed'),
      });
    } finally {
      setIsLoading(false);
    }
  };
  
  // Restore from backup
  const handleRestore = () => {
    if (!source) {
      setMessage({
        type: 'error',
        text: t('settings.backup.fileRequired'),
        scope: 'restore',
      });
      return;
    }
    
    // Get selected options
    const selectedOptions = Object.entries(restoreSelections)
      .filter(([_, selected]) => selected)
      .map(([key]) => key);
    
    if (selectedOptions.length === 0) {
      setMessage({
        type: 'error',
        text: t('settings.backup.selectRestoreOne'),
        scope: 'restore',
      });
      return;
    }
    
    // Show confirmation dialog
    setShowRestoreConfirm(true);
  };
  
  // Confirm restore
  const confirmRestore = async () => {
    if (restoringRef.current || !source) return;
    restoringRef.current = true;
    log.debug('Restoring from backup with selections:', restoreSelections);
    setIsLoading(true);
    setMessage(null);
    setShowRestoreConfirm(false);
    
    try {
      // Get selected options
      const selectedOptions = Object.entries(restoreSelections)
        .filter(([_, selected]) => selected)
        .map(([key]) => key);
      
      if (source instanceof File) void restoreFile(source, selectedOptions);
      else await restoreKept(source, selectedOptions);
      setSource(null);
      jobsRef.current?.focus();
    } catch (error) {
      log.error('Error restoring from backup:', error);
      setMessage({
        type: 'error',
        text: t(error instanceof UploadDiskFullError ? 'settings.backup.sendingDiskFull' : 'settings.backup.restoreIncomplete'),
        scope: 'restore',
      });
    } finally {
      restoringRef.current = false;
      setIsLoading(false);
    }
  };
  
  // Select/deselect all options
  const selectAllBackup = (select: boolean) => {
    const newSelections = { ...backupSelections };
    ordinaryBackupOptions.forEach(option => {
      newSelections[option.key] = select;
    });
    setBackupSelections(newSelections);
  };
  
  const selectAllRestore = (select: boolean) => {
    const newSelections = { ...restoreSelections };
    backupOptions.forEach(option => {
      newSelections[option.key] = select;
    });
    setRestoreSelections(newSelections);
  };

  return (
    <Box sx={{ width: '100%' }}>
      <StorageUsageSettings />
      <PersonaRecoverySettings />
      <CredentialTransferSettings />

      <Alert severity="info" sx={{ mb: 2 }}>
        {t('settings.backup.personaScope')}
      </Alert>

      {message && message.scope !== 'restore' && (
        <Alert severity={message.type} sx={{ mb: 2 }}>
          {message.text}
        </Alert>
      )}

      {/* Backup Section */}
      <Paper sx={{ p: 3, mb: 3 }}>
        <Typography variant="subtitle1" component="h3" gutterBottom sx={{ fontWeight: "bold" }}>
          {t('settings.backup.create')}
        </Typography>
        
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {t('settings.backup.createHelp')}
        </Typography>
        <Alert severity="info" sx={{ mb: 2 }}>{t('settings.backup.credentialOmission')}</Alert>
        
        <Box sx={{ mb: 2 }}>
          <Button 
            size="small" 
            onClick={() => selectAllBackup(true)}
            sx={{ mr: 1 }}
          >
            {t('settings.backup.selectAll')}
          </Button>
          <Button 
            size="small" 
            onClick={() => selectAllBackup(false)}
          >
            {t('settings.backup.deselectAll')}
          </Button>
        </Box>
        
        <FormGroup sx={{ mb: 3 }}>
          {ordinaryBackupOptions.map((option) => (
            <FormControlLabel
              key={option.key}
              control={
                <Checkbox
                  checked={backupSelections[option.key]}
                  onChange={handleBackupCheckboxChange}
                  name={option.key}
                />
              }
              label={
                <Box>
                  <Typography variant="body1">{t(option.labelKey)}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {t(option.descriptionKey)}
                  </Typography>
                </Box>
              }
            />
          ))}
        </FormGroup>
        
        <Button
          variant="contained"
          onClick={handleBackup}
          disabled={isLoading || Object.values(backupSelections).every(v => !v)}
          startIcon={isLoading ? <CircularProgress size={20} /> : null}
        >
          {isLoading ? t('settings.backup.creating') : t('settings.backup.create')}
        </Button>
      </Paper>

      <Paper sx={{ p: { xs: 2, sm: 3 }, mb: 3 }}>
        <Typography ref={jobsRef} tabIndex={-1} variant="subtitle1" component="h3" gutterBottom sx={{ fontWeight: 'bold' }}>
          {t('settings.backup.list')}
        </Typography>
        <Typography variant="body2" color="text.secondary">{t('settings.backup.listHelp')}</Typography>
        <BackupJobs
          backups={backups}
          file={file}
          optionNames={optionNames}
          onRestore={(backup) => { setSource(backup); setMessage(null); restoreRef.current?.focus(); }}
          onSendAgain={() => { if (file) void restoreFile(file.file, file.selections); }}
          onAsk={(method, backup) => void ask(method, backup)}
        />
      </Paper>

      {/* Restore Section */}
      <Paper sx={{ p: { xs: 2, sm: 3 } }}>
        <Typography ref={restoreRef} tabIndex={-1} variant="subtitle1" component="h3" gutterBottom sx={{ fontWeight: "bold" }}>
          {t('settings.backup.restore')}
        </Typography>
        
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {t('settings.backup.restoreHelp')}
        </Typography>

        {message?.scope === 'restore' && (
          <Alert ref={restoreMessageRef} tabIndex={-1} severity={message.type}
            role={message.type === 'success' ? 'status' : 'alert'} sx={{ mb: 2 }}>
            {message.text}
          </Alert>
        )}
        
        <Box sx={{ mb: 3 }}>
          <Button
            variant="outlined"
            component="label"
            disabled={isLoading}
            sx={{ mb: 2, minHeight: 44 }}
          >
            {t('settings.backup.selectFile')}
            <input
              type="file"
              hidden
              accept=".zip"
              aria-label={t('settings.backup.selectFile')}
              disabled={isLoading}
              onChange={handleFileSelect}
            />
          </Button>
          
          {source && (
            <Typography variant="body2" sx={{ ml: 1, overflowWrap: 'anywhere' }}>
              {t('settings.backup.selectedFile', { name: source instanceof File ? source.name : source.fileName })}
            </Typography>
          )}
        </Box>
        
        <Divider sx={{ mb: 2 }} />
        
        <Typography variant="subtitle2" component="h4" gutterBottom>
          {t('settings.backup.restoreOptions')}
        </Typography>
        
        <Box sx={{ mb: 2, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          <Button 
            size="small" 
            onClick={() => selectAllRestore(true)}
            disabled={isLoading}
            sx={{ minHeight: 44 }}
          >
            {t('settings.backup.selectAll')}
          </Button>
          <Button 
            size="small" 
            onClick={() => selectAllRestore(false)}
            disabled={isLoading}
            sx={{ minHeight: 44 }}
          >
            {t('settings.backup.deselectAll')}
          </Button>
        </Box>
        
        <FormGroup sx={{ mb: 3 }}>
          {backupOptions.map((option) => (
            <FormControlLabel
              key={option.key}
              control={
                <Checkbox
                  checked={restoreSelections[option.key]}
                  disabled={isLoading}
                  onChange={handleRestoreCheckboxChange}
                  name={option.key}
                />
              }
              label={
                <Box>
                  <Typography variant="body1">{t(option.labelKey)}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {t(option.descriptionKey)}
                  </Typography>
                </Box>
              }
            />
          ))}
        </FormGroup>
        
        <Button
          variant="contained"
          color="warning"
          ref={restoreButtonRef}
          onClick={handleRestore}
          sx={{ minHeight: 44 }}
          disabled={isLoading || !source || (file !== null && !file.problem) || Object.values(restoreSelections).every(v => !v)}
          startIcon={isLoading ? <CircularProgress size={20} /> : null}
        >
          {isLoading ? t('settings.backup.restoring') : t('settings.backup.restore')}
        </Button>
      </Paper>

      {/* Confirmation Dialog */}
      <Dialog
        open={showRestoreConfirm}
        onClose={() => setShowRestoreConfirm(false)}
        disableRestoreFocus
        slotProps={{ transition: { onExited: () => (source ? restoreButtonRef : jobsRef).current?.focus() } }}
        aria-labelledby="restore-confirm-title"
      >
        <DialogTitle id="restore-confirm-title">{t('settings.backup.confirmTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t('settings.backup.confirmBody')}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowRestoreConfirm(false)} sx={{ minHeight: 44 }}>{t('common.cancel')}</Button>
          <Button onClick={confirmRestore} color="warning" variant="contained" sx={{ minHeight: 44 }}>
            {t('settings.backup.restoreAction')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
