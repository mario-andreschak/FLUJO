'use client';

// PackageFlowPreview (issue #407)
// -----------------------------------------------------------------------------
// Safe, READ-ONLY browsing of a flow that ships inside a package the user has
// not installed yet. It renders the manifest's graph with the same FlowBuilder
// node/edge components but with every mutation affordance switched off: no dragging, no
// connecting, no selection, no persistence callbacks and no execution.
//
// A textual outline is always available (and is the automatic fallback for a
// malformed or unrenderable graph) so the preview stays usable for keyboard and
// screen-reader users, and never turns a bad package into a broken wizard.

import React, { useMemo, useState } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { ReactFlow, ReactFlowProvider, type Edge, type Node } from '@xyflow/react';
import { kindName, stepName } from '@/frontend/components/Agents/steps/stepWords';
import { ARROW, edgeTypes, nodeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { NodeType } from '@/shared/types/flow';
import type { PackageFlowInfo } from '@/shared/types/package/install';

/** Hard cap: past this a package graph is outlined textually, never rendered. */
const MAX_PREVIEW_NODES = 400;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A package graph node that React Flow can draw: an id and a position; other fields pass through. */
function previewNode(value: unknown): Node | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !isRecord(value.position)) return null;
  const { x, y } = value.position;
  if (typeof x !== 'number' || typeof y !== 'number') return null;
  return {
    ...value,
    id: value.id,
    position: { x, y },
    data: isRecord(value.data) ? value.data : {},
    type: typeof value.type === 'string' ? value.type : undefined,
  };
}

/** A package graph edge that React Flow can draw: an id, a source and a target. */
function previewEdge(value: unknown): Edge | null {
  if (!isRecord(value) || typeof value.id !== 'string'
    || typeof value.source !== 'string' || typeof value.target !== 'string') return null;
  return { ...value, id: value.id, source: value.source, target: value.target };
}

/** The name of a step, and its kind when the name does not say it already. */
function stepLine({ type, label }: PackageFlowInfo['nodeSummary'][number], t: Translator): string {
  const kind = kindName(type, t);
  const name = stepName({ data: { type: type as NodeType, label } }, t, undefined);
  return name === kind ? kind : `${name} · ${kind}`;
}

interface Props {
  flow: PackageFlowInfo;
  /** Start collapsed to the textual outline (large packages stay responsive). */
  defaultTextual?: boolean;
}

export default function PackageFlowPreview({ flow, defaultTextual = false }: Props) {
  const { t, formatNumber } = useI18n();
  const theme = useTheme();

  const prepared = useMemo(() => {
    if (!flow.graph) {
      return { nodes: [] as Node[], edges: [] as Edge[], error: flow.graphError ?? 'no graph' };
    }
    if (flow.nodeCount > MAX_PREVIEW_NODES) {
      return { nodes: [] as Node[], edges: [] as Edge[], error: 'too many nodes' };
    }
    try {
      const nodes = (flow.graph.nodes ?? []).flatMap((n) => {
        const node = previewNode(n);
        return node ? [{ ...node, draggable: false, selectable: false, connectable: false }] : [];
      });
      const edges = (flow.graph.edges ?? []).flatMap((e) => {
        const edge = previewEdge(e);
        return edge ? [{ ...edge, selectable: false, markerEnd: ARROW, markerStart: edge.markerStart && ARROW }] : [];
      });
      return { nodes, edges, error: null as string | null };
    } catch (err) {
      return {
        nodes: [] as Node[],
        edges: [] as Edge[],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [flow]);

  const canRenderGraph = prepared.error === null && prepared.nodes.length > 0;
  const [textual, setTextual] = useState(defaultTextual || !canRenderGraph);
  const showGraph = canRenderGraph && !textual;

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        sx={{ alignItems: { sm: 'center' }, justifyContent: "space-between",  mb: 1 }}
      >
        <Typography variant="body2" color="textSecondary">
          {t('packages.install.nodesEdges', {
            nodes: formatNumber(flow.nodeCount),
            edges: formatNumber(flow.edgeCount),
          })}
        </Typography>
        {canRenderGraph && (
          <QuietButton
            size="small"
            onClick={() => setTextual((current) => !current)}
          >
            {textual ? t('packages.install.showGraph') : t('packages.install.showList')}
          </QuietButton>
        )}
      </Stack>

      {!canRenderGraph && flow.nodeCount > 0 && (
        <Alert severity="info" sx={{ mb: 1 }}>
          {t('packages.install.graphUnavailable')}
        </Alert>
      )}

      {showGraph ? (
        <Box
          role="img"
          aria-label={t('packages.install.graphAria', { name: flow.effectiveName || flow.name })}
          sx={{
            height: 340,
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
            overflow: 'hidden',
            bgcolor: 'background.default',
          }}
        >
          <ReactFlowProvider>
            <ReactFlow
              nodes={prepared.nodes}
              edges={prepared.edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultMarkerColor={theme.palette.text.secondary}
              fitView
              attributionPosition="bottom-right"
              proOptions={{ hideAttribution: true }}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              panOnDrag
              zoomOnScroll
              zoomOnPinch
              zoomOnDoubleClick={false}
              onNodeClick={(event) => event.preventDefault()}
              onEdgeClick={(event) => event.preventDefault()}
            />
          </ReactFlowProvider>
        </Box>
      ) : (
        <Box
          component="ul"
          aria-label={t('packages.install.outlineAria', { name: flow.effectiveName || flow.name })}
          sx={{ m: 0, pl: 2, maxHeight: 340, overflow: 'auto' }}
        >
          {flow.nodeSummary.length === 0 && (
            <Typography component="li" variant="body2" color="text.secondary" sx={{ listStyle: 'none', ml: -2 }}>
              {t('packages.install.emptyFlow')}
            </Typography>
          )}
          {flow.nodeSummary.map((node, index) => (
            <Box component="li" key={`${node.id}-${index}`} sx={{ mb: 0.5 }}>
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                {stepLine(node, t)}
              </Typography>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
