"use client";

import React, { useMemo, useState } from 'react';
import {
  Box,
  Chip,
  Container,
  Divider,
  InputAdornment,
  Link as MuiLink,
  Paper,
  TextField,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded';
import { buildOpenApiDocument } from './openApi';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import {
  API_GROUPS,
  ApiEndpoint,
  HttpMethod,
  workspaceAwareEndpointPath,
  workspaceHeaderForReference,
} from './apiEndpoints';
import { saveAsFile } from '@/frontend/utils/saveAsFile';
import { PageHead, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import StickySearchBar from '@/frontend/components/shared/StickySearchBar';
import { useAutoFocusSearch } from '@/frontend/hooks/useAutoFocusSearch';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { ForOneself } from '@/frontend/access/LookOnly';

const GROUP_MESSAGE_KEYS = {
  workspaces: { name: 'docs.group.workspaces.name', description: 'docs.group.workspaces.description' },
  trash: { name: 'docs.group.trash.name', description: 'docs.group.trash.description' },
  tickets: { name: 'docs.group.tickets.name', description: 'docs.group.tickets.description' },
  'persistent-agents': { name: 'docs.group.persistentAgents.name', description: 'docs.group.persistentAgents.description' },
  openai: { name: 'docs.group.openai.name', description: 'docs.group.openai.description' },
  conversations: { name: 'docs.group.conversations.name', description: 'docs.group.conversations.description' },
  model: { name: 'docs.group.model.name', description: 'docs.group.model.description' },
  flow: { name: 'docs.group.flow.name', description: 'docs.group.flow.description' },
  'planned-executions': { name: 'docs.group.planned.name', description: 'docs.group.planned.description' },
  mcp: { name: 'docs.group.mcp.name', description: 'docs.group.mcp.description' },
  'mcp-proxy': { name: 'docs.group.proxy.name', description: 'docs.group.proxy.description' },
  'mcp-flows': { name: 'docs.group.mcpFlows.name', description: 'docs.group.mcpFlows.description' },
  oauth: { name: 'docs.group.oauth.name', description: 'docs.group.oauth.description' },
  env: { name: 'docs.group.env.name', description: 'docs.group.env.description' },
  storage: { name: 'docs.group.storage.name', description: 'docs.group.storage.description' },
  system: { name: 'docs.group.system.name', description: 'docs.group.system.description' },
} as const;

function MethodChip({ method }: { method: HttpMethod }) {
  return (
    <Chip
      label={method}
      size="small"
      sx={{
        fontWeight: 650,
        fontFamily: 'var(--font-geist-mono), monospace',
      }}
    />
  );
}

function EndpointCard({ endpoint, workspace }: { endpoint: ApiEndpoint; workspace: string }) {
  const { t } = useI18n();
  const displayedPath = workspaceAwareEndpointPath(endpoint.path, workspace);
  const paramsLabel = endpoint.paramsLabel === 'Body'
    ? t('docs.label.body')
    : endpoint.paramsLabel === 'Query'
      ? t('docs.label.query')
      : endpoint.paramsLabel === 'Form data'
        ? t('docs.label.form')
        : t('docs.parameters');
  return (
    <Paper variant="outlined" sx={{ p: 2, mb: 1.5 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1 }}>
        <MethodChip method={endpoint.method} />
        {endpoint.alsoMethods?.map((m) => <MethodChip key={m} method={m} />)}
        <Typography
          component="code"
          sx={{ fontFamily: 'var(--font-geist-mono), monospace', wordBreak: 'break-all' }}
        >
          {displayedPath}
        </Typography>
      </Box>

      <Typography variant="body2" color="text.secondary" sx={{ mb: endpoint.params?.length ? 1.5 : 0 }}>
        {endpoint.summary}
      </Typography>
      {endpoint.requestBody === 'none' && (
        <Typography variant="caption" sx={{ display: 'block', mt: 0.5, fontWeight: 700, textTransform: 'uppercase', color: 'text.secondary' }}>
          {t('docs.noBody')}
        </Typography>
      )}

      {endpoint.params && endpoint.params.length > 0 && (
        <Box sx={{ mb: 1 }}>
          <Typography variant="caption" sx={{ fontWeight: 700, textTransform: 'uppercase', color: 'text.secondary' }}>
            {paramsLabel}
          </Typography>
          <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
            {endpoint.params.map((p) => (
              <Box component="li" key={p.name} sx={{ mb: 0.25 }}>
                <Typography variant="body2" component="span">
                  <Box
                    component="code"
                    sx={{ fontFamily: 'var(--font-geist-mono), monospace', fontWeight: 600 }}
                  >
                    {p.name}
                  </Box>
                  <Box component="span" sx={{ color: 'text.secondary' }}>
                    {' '}
                    {p.type}
                    {p.required ? ` · ${t('docs.required')}` : ''} — {p.description}
                  </Box>
                </Typography>
              </Box>
            ))}
          </Box>
        </Box>
      )}

      {endpoint.response && (
        <Typography variant="body2" sx={{ mt: 0.5 }}>
          <Box component="span" sx={{ fontWeight: 600 }}>
            {t('docs.response')}{' '}
          </Box>
          <Box component="span" sx={{ color: 'text.secondary' }}>
            {endpoint.response}
          </Box>
        </Typography>
      )}

      {endpoint.notes?.map((note, i) => (
        <Typography key={i} variant="caption" sx={{ display: 'flex', gap: 0.75, mt: 1, color: 'text.secondary' }}>
          <InfoOutlinedIcon fontSize="inherit" sx={{ flexShrink: 0, mt: '0.25em' }} />
          <span>{note}</span>
        </Typography>
      ))}

      {endpoint.details && (
        <Box
          component="pre"
          sx={{
            mt: 1.5,
            p: 1.5,
            bgcolor: 'action.hover',
            borderRadius: 1,
            typography: 'caption',
            fontFamily: 'monospace',
            whiteSpace: 'pre-wrap',
            overflowX: 'auto',
            m: 0,
            mb: 0,
          }}
        >
          {endpoint.details}
        </Box>
      )}
    </Paper>
  );
}

const readOrigin = () => window.location.origin;

export default function ApiReference() {
  const { t } = useI18n();
  const workspace = getSelectedWorkspace();
  const workspaceHeader = workspaceHeaderForReference(workspace);
  const [query, setQuery] = useState('');
  const searchInputRef = useAutoFocusSearch();
  const origin = useBrowserValue(readOrigin, '');

  const downloadOpenApi = () => {
    const document_ = buildOpenApiDocument(API_GROUPS, origin || 'http://localhost:4200', 'current');
    saveAsFile(new Blob([JSON.stringify(document_, null, 2)], { type: 'application/json' }), 'flujo-openapi.json');
  };

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return API_GROUPS;
    return API_GROUPS.map((group) => {
      const endpoints = group.endpoints.filter((e) => {
        const haystack = `${e.method} ${(e.alsoMethods ?? []).join(' ')} ${e.path} ${e.summary}`.toLowerCase();
        return haystack.includes(q) || group.name.toLowerCase().includes(q);
      });
      return { ...group, endpoints };
    }).filter((g) => g.endpoints.length > 0);
  }, [query]);

  const groupName = (group: { id: string; name: string }) => {
    const keys = GROUP_MESSAGE_KEYS[group.id as keyof typeof GROUP_MESSAGE_KEYS];
    return keys ? t(keys.name) : group.name;
  };

  return (
    <Container maxWidth="md" sx={{ py: { xs: 2, md: 2.5 } }}>
      <QuietButton href="/docs" startIcon={<ArrowBackRounded />} sx={{ ml: -1.5 }}>{t('help.title')}</QuietButton>
      <Box sx={{ mb: 3 }}><PageHead title={t('docs.title')} description={t('docs.description')} /></Box>

      <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
        <Typography variant="subtitle2" gutterBottom>
          {t('docs.baseUrl')}
        </Typography>
        <Typography component="code" sx={{ fontFamily: 'var(--font-geist-mono), monospace' }}>{origin}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {t('docs.baseHelp', { url: `${origin}/v1` })}
        </Typography>
        {/* The industry-standard export of this same reference (#1278). */}
        <Box sx={{ mt: 1.5, display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
          <QuietButton startIcon={<DownloadRoundedIcon />} onClick={downloadOpenApi}>
            {t('docs.openApiDownload')}
          </QuietButton>
          <Typography variant="caption" color="text.secondary">{t('docs.openApiHelp')}</Typography>
        </Box>
        {workspaceHeader && (
          <Box sx={{ mt: 1.5 }}>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
              {t('workspace.selected', { workspace })}
            </Typography>
            <Box
              component="code"
              sx={{
                display: 'inline-block',
                px: 1,
                py: 0.5,
                borderRadius: 1,
                bgcolor: 'action.hover',
                typography: 'body2',
                fontFamily: 'var(--font-geist-mono), monospace',
              }}
            >
              {workspaceHeader}
            </Box>
          </Box>
        )}
      </Paper>

      <StickySearchBar mode="page" sx={{ mb: 3 }}>
        <ForOneself>
          <TextField
            fullWidth
            size="small"
            inputRef={searchInputRef}
            placeholder={t('docs.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            slotProps={{ input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            } }}
          />
        </ForOneself>
      </StickySearchBar>

      {filteredGroups.length === 0 && (
        <Typography color="text.secondary">{t('docs.noMatches', { query })}</Typography>
      )}

      {filteredGroups.length > 1 && (
        <Box component="nav" aria-label={t('docs.contents')} sx={{ mb: 4 }}>
          <Typography variant="subtitle2" gutterBottom>{t('docs.contents')}</Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {filteredGroups.map((group) => (
              <Chip
                key={group.id}
                component="a"
                href={`#${group.id}`}
                clickable
                variant="outlined"
                label={`${groupName(group)} (${group.endpoints.length})`}
              />
            ))}
          </Box>
        </Box>
      )}

      {filteredGroups.map((group) => (
        <Box key={group.id} sx={{ mb: 4, scrollMarginTop: 96 }} id={group.id}>
          <Typography component="h2" variant="h2" gutterBottom>
            {groupName(group)}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {GROUP_MESSAGE_KEYS[group.id as keyof typeof GROUP_MESSAGE_KEYS]
              ? t(GROUP_MESSAGE_KEYS[group.id as keyof typeof GROUP_MESSAGE_KEYS].description)
              : group.description}
          </Typography>
          {group.endpoints.map((e) => (
            <EndpointCard key={`${e.method} ${e.path}`} endpoint={e} workspace={workspace} />
          ))}
        </Box>
      ))}

      <Divider sx={{ my: 3 }} />
      <Typography variant="caption" color="text.secondary">
        <MuiLink href="https://github.com/mario-andreschak/FLUJO" target="_blank" rel="noopener">
          {t('docs.security')}
        </MuiLink>
      </Typography>
    </Container>
  );
}
