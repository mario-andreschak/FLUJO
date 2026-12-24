import React, { RefObject, useState, useEffect } from 'react';
import {
  Box,
  Typography,
  CircularProgress,
  List,
  TextField,
  InputAdornment,
  Paper,
  Card,
  CardContent,
  Tabs,
  Tab,
  Chip,
  Alert,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import DescriptionIcon from '@mui/icons-material/Description';
import { createLogger } from '@/utils/logger';
import { PromptBuilderRef } from '@/frontend/components/shared/PromptBuilder';
import { mcpService } from '@/frontend/services/mcp';
import { MCPResource, MCPResourceTemplate } from '@/shared/types/mcp';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { serverIsUsable } from '@/shared/config/mcpIdleClose';
import { shownServerName } from '@/frontend/utils/shownServerName';

const log = createLogger('frontend/components/flow/FlowBuilder/Modals/ProcessNodePropertiesModal/ServerResources');

interface ConnectedMcpNode {
  nodeId: string;
  serverName: string;
  status: string;
  disabled?: boolean;
  enabledTools: string[];
}

interface ServerResourcesProps {
  connectedMcpNodes: ConnectedMcpNode[];
  servers?: ReadonlyArray<{ name: string; shownName?: string }>;
  // Insert a resource pill for (serverName, uri) into the prompt.
  handleInsertResourceBinding: (serverName: string, uri: string) => void;
  promptBuilderRef: RefObject<PromptBuilderRef | null>;
}

/**
 * "Give this step access to…" — browse the resources published by the MCP servers wired
 * into this Process node and insert a resource pill (rendered into the prompt as content
 * at run time). Self-contained: fetches resources directly from the MCP service, so it
 * needs no extra data plumbing from the modal.
 */
const ServerResources: React.FC<ServerResourcesProps> = ({
  connectedMcpNodes,
  servers,
  handleInsertResourceBinding,
  promptBuilderRef,
}) => {
  const { t } = useI18n();
  const [pickedNodeId, setPickedNodeId] = useState<string | null>(null);
  const [resources, setResources] = useState<MCPResource[]>([]);
  const [templates, setTemplates] = useState<MCPResourceTemplate[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [searchQuery, setSearchQuery] = useState('');

  // Until the user picks one, the first connected node is selected.
  const selectedNodeId = pickedNodeId ?? connectedMcpNodes[0]?.nodeId ?? null;
  const selectedNode = connectedMcpNodes.find((n) => n.nodeId === selectedNodeId);
  const selectedServer = selectedNode?.serverName;

  const [loadedFor, setLoadedFor] = useState<string | undefined>(undefined);
  if (selectedServer !== loadedFor) {
    setLoadedFor(selectedServer);
    if (selectedServer) {
      setIsLoading(true);
      setError(undefined);
    } else {
      setResources([]);
      setTemplates([]);
    }
  }

  useEffect(() => {
    if (!selectedServer) return;
    let current = true;
    const load = async () => {
      try {
        const result = await mcpService.listServerResources(selectedServer);
        if (!current) return;
        setResources(result.resources || []);
        setTemplates(result.resourceTemplates || []);
        setError(result.error);
      } catch (e) {
        if (!current) return;
        log.warn(`Failed to load resources for ${selectedServer}`, e);
        setError(e instanceof Error ? e.message : t('flows.serverResources.loadFailed'));
      } finally {
        if (current) setIsLoading(false);
      }
    };
    void load();
    return () => { current = false; };
  }, [selectedServer, t]);

  const matchesQuery = (text: string) => text.toLowerCase().includes(searchQuery.toLowerCase().trim());
  const filteredResources = searchQuery.trim()
    ? resources.filter((r) => matchesQuery(r.name || '') || matchesQuery(r.uri) || matchesQuery(r.description || ''))
    : resources;
  const filteredTemplates = searchQuery.trim()
    ? templates.filter((t) => matchesQuery(t.name || '') || matchesQuery(t.uriTemplate) || matchesQuery(t.description || ''))
    : templates;

  const insert = (uri: string) => {
    if (selectedServer && uri) {
      handleInsertResourceBinding(selectedServer, uri);
    }
  };

  return (
    <Box sx={{ mt: 4, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Typography variant="subtitle1" gutterBottom>
        {t('flows.serverResources.title')}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ mb: 1 }}>
        {t('flows.serverResources.help')}
      </Typography>

      {connectedMcpNodes.length === 0 ? (
        <Box sx={{ p: 2, border: '1px dashed rgba(0, 0, 0, 0.12)', borderRadius: 1 }}>
          <Typography color="text.secondary" align="center">
            {t('flows.serverTools.noneConnected')}
          </Typography>
          <Typography variant="caption" color="text.secondary" align="center" sx={{ display: "block",  mt: 1 }}>
            {t('flows.serverResources.connectHelp')}
          </Typography>
        </Box>
      ) : (
        <Box sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, height: 'calc(100% - 40px)' }}>
          <Tabs
            value={selectedNodeId || connectedMcpNodes[0]?.nodeId || ''}
            onChange={(_, value) => setPickedNodeId(value)}
            variant="scrollable"
            scrollButtons="auto"
            sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}
          >
            {connectedMcpNodes.map((mcpNode) => (
              <Tab
                key={mcpNode.nodeId}
                value={mcpNode.nodeId}
                label={
                  <Typography
                    variant="body2"
                    sx={{
                      color:
                        mcpNode.status === 'connected'
                          ? 'success.main'
                          : mcpNode.status === 'error'
                            ? 'error.main'
                            : 'text.secondary',
                    }}
                  >
                    {shownServerName(servers, mcpNode.serverName)}
                  </Typography>
                }
                sx={{ textTransform: 'none', minHeight: 48, opacity: serverIsUsable(mcpNode) ? 1 : 0.7 }}
              />
            ))}
          </Tabs>

          <TextField
            placeholder={t('flows.serverResources.search')}
            variant="outlined"
            size="small"
            fullWidth
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            sx={{ mb: 2 }}
            slotProps={{ input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            } }}
          />

          {error && <Alert severity="warning" sx={{ mb: 2 }}>{error}</Alert>}

          <Paper variant="outlined" sx={{ flexGrow: 1, overflow: 'auto', p: 0, height: 'calc(100% - 140px)' }}>
            {isLoading ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', p: 2 }}>
                <CircularProgress size={24} />
              </Box>
            ) : selectedNode && !serverIsUsable(selectedNode) && resources.length === 0 && templates.length === 0 ? (
              <Box sx={{ p: 2, textAlign: 'center' }}>
                <Typography color="text.secondary">
                  {t('flows.serverResources.notConnected', { server: selectedServer || '' })}
                </Typography>
              </Box>
            ) : filteredResources.length === 0 && filteredTemplates.length === 0 ? (
              <Box sx={{ p: 2, textAlign: 'center' }}>
                <Typography color="text.secondary">
                  {searchQuery.trim()
                    ? t('flows.serverResources.noMatch', { search: searchQuery })
                    : t('flows.serverResources.none')}
                </Typography>
              </Box>
            ) : (
              <List disablePadding>
                {filteredResources.map((r) => (
                  <ResourceCard
                    key={r.uri}
                    primary={r.name || r.uri}
                    secondary={r.description || r.uri}
                    chip={r.mimeType}
                    tooltip={t('flows.serverResources.add', { resource: r.name || r.uri })}
                    onClick={() => insert(r.uri)}
                  />
                ))}
                {filteredTemplates.map((template) => (
                  <ResourceCard
                    key={template.uriTemplate}
                    primary={template.name || template.uriTemplate}
                    secondary={template.description || template.uriTemplate}
                    chip="template"
                    tooltip={t('flows.serverResources.addTemplate', { template: template.uriTemplate })}
                    onClick={() => insert(template.uriTemplate)}
                  />
                ))}
              </List>
            )}
          </Paper>
        </Box>
      )}
    </Box>
  );
};

const ResourceCard: React.FC<{
  primary: string;
  secondary: string;
  chip?: string;
  tooltip: string;
  onClick: () => void;
}> = ({ primary, secondary, chip, tooltip, onClick }) => (
  <Card
    variant="outlined"
    onClick={onClick}
    title={tooltip}
    sx={{
      mb: 1,
      mx: 1,
      mt: 1,
      cursor: 'pointer',
      '&:hover': { boxShadow: 1, bgcolor: 'action.hover' },
    }}
  >
    <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <Box sx={{ width: '100%' }}>
          <Typography variant="subtitle2" component="div" sx={{ display: 'flex', alignItems: 'center' }}>
            <DescriptionIcon fontSize="small" sx={{ mr: 1, color: 'primary.main' }} />
            {primary}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, wordBreak: 'break-all' }}>
            {secondary}
          </Typography>
        </Box>
        {chip && <Chip size="small" label={chip} sx={{ ml: 1, flexShrink: 0 }} />}
      </Box>
    </CardContent>
  </Card>
);

export default ServerResources;
