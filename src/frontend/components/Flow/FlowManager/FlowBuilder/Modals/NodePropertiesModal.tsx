"use client";

import React, { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Switch,
  FormControlLabel,
  Typography,
  Box,
  Divider,
  Tabs,
  Tab,
} from '@mui/material';
import PromptBuilder from '@/frontend/components/shared/PromptBuilder';
import { FlowNode } from '@/frontend/types/flow/flow';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';

interface NodePropertiesModalProps {
  open: boolean;
  node: FlowNode | null;
  onClose: () => void;
  onSave: (nodeId: string, data: FlowNode['data']) => void;
}

interface NodePropertyDefinition {
  key: string;
  label: TranslationKey;
  type: 'text' | 'number' | 'select' | 'boolean';
  multiline?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: TranslationKey }>;
}

const NODE_TYPE_KEYS: Record<string, TranslationKey> = {
  start: 'flows.properties.type.start',
  process: 'flows.properties.type.process',
  finish: 'flows.properties.type.finish',
  mcp: 'flows.properties.type.app',
};

const getNodeProperties = (nodeType: string): NodePropertyDefinition[] => {
  switch (nodeType) {
    case 'start':
      return [
        { key: 'prompt', label: 'flows.properties.prompt', type: 'text', multiline: true },
        { key: 'systemMessage', label: 'flows.properties.systemMessage', type: 'text', multiline: true },
        { key: 'temperature', label: 'flows.properties.temperature', type: 'number', min: 0, max: 1, step: 0.1 },
      ];
    case 'process':
      return [
        {
          key: 'operation',
          label: 'flows.properties.operation',
          type: 'select',
          options: [
            { value: 'transform', label: 'flows.properties.transform' },
            { value: 'filter', label: 'flows.properties.filter' },
            { value: 'aggregate', label: 'flows.properties.aggregate' },
          ],
        },
        { key: 'enabled', label: 'flows.properties.enabled', type: 'boolean' },
      ];
    case 'finish':
      return [
        {
          key: 'format',
          label: 'flows.properties.format',
          type: 'select',
          options: [
            { value: 'text', label: 'flows.properties.text' },
            { value: 'json', label: 'flows.properties.json' },
            { value: 'markdown', label: 'flows.properties.markdown' },
          ],
        },
        { key: 'template', label: 'flows.properties.template', type: 'text', multiline: true },
      ];
    case 'mcp':
      return [
        { key: 'channels', label: 'flows.properties.channels', type: 'number', min: 1, max: 10, step: 1 },
        {
          key: 'mode',
          label: 'flows.properties.mode',
          type: 'select',
          options: [
            { value: 'serial', label: 'flows.properties.serial' },
            { value: 'parallel', label: 'flows.properties.parallel' },
            { value: 'conditional', label: 'flows.properties.conditional' },
          ],
        },
      ];
    default:
      return [];
  }
};

export const NodePropertiesModal = ({ open, node, onClose, onSave }: NodePropertiesModalProps) => {
  const { t } = useI18n();
  // Clone node data to avoid direct mutation
  const [nodeData, setNodeData] = React.useState<{
    label: string;
    type: string;
    description?: string;
    properties: Record<string, unknown>;
  } | null>(null);
  
  // Tab state for the modal sections
  const [activeTab, setActiveTab] = useState(0);

  const seedDeps = [node, open];
  const [seededFor, setSeededFor] = useState<readonly unknown[] | null>(null);
  if (!seededFor || seedDeps.some((dep, index) => dep !== seededFor[index])) {
    setSeededFor(seedDeps);
    if (node) {
      setNodeData({
        ...node.data,
        properties: { ...node.data.properties }
      });
    }
  }

  const handlePropertyChange = (key: string, value: unknown) => {
    setNodeData((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        properties: {
          ...prev.properties,
          [key]: value,
        },
      };
    });
  };

  const handleSave = () => {
    if (node && nodeData) {
      onSave(node.id, nodeData);
      onClose();
    }
  };

  const renderField = (property: NodePropertyDefinition) => {
    if (!nodeData) return null;
    
    const value = nodeData.properties?.[property.key] ?? '';

    switch (property.type) {
      case 'text':
        return (
          <TextField
            key={property.key}
            fullWidth
            label={t(property.label)}
            multiline={property.multiline}
            rows={property.multiline ? 4 : 1}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => handlePropertyChange(property.key, e.target.value)}
            margin="normal"
          />
        );
      case 'number':
        return (
          <TextField
            key={property.key}
            fullWidth
            type="number"
            label={t(property.label)}
            value={typeof value === 'number' || typeof value === 'string' ? value : ''}
            slotProps={{ htmlInput: {
              min: property.min,
              max: property.max,
              step: property.step,
            } }}
            onChange={(e) => handlePropertyChange(property.key, Number(e.target.value))}
            margin="normal"
          />
        );
      case 'select':
        return (
          <FormControl key={property.key} fullWidth margin="normal">
            <InputLabel>{t(property.label)}</InputLabel>
            <Select
              value={typeof value === 'string' || typeof value === 'number' ? value : ''}
              label={t(property.label)}
              onChange={(e) => handlePropertyChange(property.key, e.target.value)}
            >
              {(property.options ?? []).map((option) => (
                <MenuItem key={option.value} value={option.value}>
                  {t(option.label)}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        );
      case 'boolean':
        return (
          <FormControlLabel
            key={property.key}
            control={
              <Switch
                checked={typeof value === 'boolean' ? value : false}
                onChange={(e) => handlePropertyChange(property.key, e.target.checked)}
              />
            }
            label={t(property.label)}
            sx={{ my: 1 }}
          />
        );
      default:
        return null;
    }
  };

  if (!node || !nodeData) return null;

  const properties = getNodeProperties(node.data.type);
  const nodeTypeLabel = t(NODE_TYPE_KEYS[node.data.type] ?? 'flows.properties.type.node');

  return (
    <Dialog 
      open={open} 
      onClose={onClose}
      maxWidth="xl"
      fullWidth
      slotProps={{ paper: {
        sx: { 
          borderTop: 5, 
          borderColor: 'primary.main',
          height: '90vh',
          maxHeight: '90vh'
        }
      } }}
    >
      <DialogHeaderActions
        title={t('flows.properties.dialogTitle', { name: nodeData.label || nodeTypeLabel })}
        onClose={onClose}
      />
      
      <Divider />
      
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', p: 0, overflow: 'hidden' }}>
        <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
          <Tabs 
            value={activeTab} 
            onChange={(e, newValue) => setActiveTab(newValue)}
            aria-label={t('flows.properties.tabs')}
          >
            <Tab label={t('flows.properties.basic')} />
            <Tab label={t('promptBuilder.title')} />
            <Tab label={t('flows.properties.advanced')} />
          </Tabs>
        </Box>
        
        <Box sx={{ p: 3, flex: 1, overflow: 'auto' }}>
          {/* Basic Properties Tab */}
          {activeTab === 0 && (
            <>
              <TextField
                fullWidth
                label={t('flows.mcpNode.label')}
                value={nodeData.label || ''}
                onChange={(e) => setNodeData({ ...nodeData, label: e.target.value })}
                margin="normal"
              />
              
              <TextField
                fullWidth
                label={t('flows.properties.description')}
                value={nodeData.description || ''}
                onChange={(e) => setNodeData({ ...nodeData, description: e.target.value })}
                margin="normal"
                multiline
                rows={2}
                helperText={t('flows.properties.descriptionHelp')}
              />
              
              <Box sx={{ mt: 3 }}>
                <Typography variant="subtitle1" gutterBottom>
                  {t('flows.nodeProperties.title')}
                </Typography>
                {properties.length > 0 ? (
                  properties.map(property => renderField(property))
                ) : (
                  <Typography color="text.secondary">
                    {t('flows.properties.none')}
                  </Typography>
                )}
              </Box>
            </>
          )}
          
          {/* Prompt Builder Tab */}
          {activeTab === 1 && (
            <Box sx={{ mt: 2 }}>
              <PromptBuilder 
                value={typeof nodeData.properties?.prompt === 'string' ? nodeData.properties.prompt : ''}
                onChange={(value) => handlePropertyChange('prompt', value)}
                label={t('flows.modal.promptTemplate')}
              />
              <Typography variant="caption" color="text.secondary" sx={{ mt: 2, display: 'block' }}>
                {t('flows.properties.promptHelp', { variable: '{input}' })}
              </Typography>
            </Box>
          )}
          
          {/* Advanced Tab */}
          {activeTab === 2 && (
            <Box sx={{ mt: 2 }}>
              <Typography variant="subtitle1" gutterBottom>
                {t('flows.properties.advanced')}
              </Typography>
              {/* Add advanced properties here if needed */}
              <Typography color="text.secondary">
                {t('flows.properties.advancedLater')}
              </Typography>
            </Box>
          )}
        </Box>
      </DialogContent>
      
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button onClick={handleSave} variant="contained" color="primary">
          {t('flows.modal.saveChanges')}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default NodePropertiesModal;
