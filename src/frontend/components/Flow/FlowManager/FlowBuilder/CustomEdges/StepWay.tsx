'use client';

import { useContext, useState } from 'react';
import { Box } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { BaseEdge, EdgeLabelRenderer, Position, getSmoothStepPath, useEdgesStore, useNodesStore, type EdgeProps } from '@xyflow/react';
import { answersInWords, ruleInWords } from '@/frontend/components/Agents/steps/wayWords';
import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { HumanRoute } from '@/utils/shared/humanStep';
import { goesBothWays, waysBetween, waysOfAnswers } from '@/utils/shared/stepWays';
import { MapEditingContext } from '../Canvas/mapEditing';
import { axisFromPosition, buildOrthogonalPath, type Point } from './orthogonalPath';
import { useBending } from './useBending';

const CORNER = 16;

interface WayData {
  waypoints?: Point[];
  /** How agents saved before there could be several kept it. */
  waypoint?: Point;
  condition?: unknown;
  debuggerActivity?: { phase: 'before' | 'after' };
}

function route({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition }: EdgeProps, points: Point[]) {
  if (!points.length) {
    const [d, x, y] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: CORNER });
    return { d, middle: { x, y }, segments: [] };
  }
  const { d, midpoint, segments } = buildOrthogonalPath(
    { x: sourceX, y: sourceY }, axisFromPosition(sourcePosition), { x: targetX, y: targetY }, axisFromPosition(targetPosition), points, CORNER,
  );
  return { d, middle: midpoint, segments };
}

const at = ({ x, y }: Point) => ({ position: 'absolute', transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` });

/** A connection, as a line people can bend on the map. In a picture of an agent it is only a line. */
function Way({ says, isDashed, ...props }: EdgeProps & { says?: string; isDashed?: boolean }) {
  const { id, data, selected, markerEnd, markerStart } = props;
  const { t } = useI18n();
  const { palette } = useTheme();
  const map = useContext(MapEditingContext);
  const [isNear, setNear] = useState(false);
  const { waypoints, waypoint, debuggerActivity } = (data ?? {}) as WayData;
  const bending = useBending(id, waypoints ?? (waypoint ? [waypoint] : []));
  const { d, middle, segments } = route(props, bending.points);
  const near = { onMouseEnter: () => setNear(true), onMouseLeave: () => setNear(false) };
  const stroke = debuggerActivity?.phase === 'after' ? palette.success.main
    : debuggerActivity || selected || (map && isNear) ? palette.primary.main : palette.text.secondary;

  return (
    <>
      <BaseEdge
        id={id}
        path={d}
        interactionWidth={0}
        markerEnd={markerEnd}
        markerStart={markerStart}
        style={{ stroke, strokeWidth: debuggerActivity ? 3 : selected ? 2 : 1.5, strokeDasharray: isDashed ? '5 4' : 'none', animation: 'none' }}
      />
      {map && <path d={d} fill="none" stroke="transparent" strokeWidth={20} style={{ cursor: !map.bend ? 'pointer' : bending.isBending ? 'grabbing' : 'grab', touchAction: 'none' }} {...near} {...(map.bend && bending.onLine(segments))} />}
      <EdgeLabelRenderer>
        {says && <CutText variant="body2" className="nodrag nopan" sx={{ ...at(middle), maxWidth: 180, px: 0.75, bgcolor: 'background.paper', color: 'text.secondary', borderRadius: 0.5, zIndex: 1 }}>{says}</CutText>}
        {map?.bend && (selected || isNear || bending.isBending) && bending.points.map((point, index) => (
          <Box
            key={index}
            className="nodrag nopan"
            title={t('flows.edge.bendHelp')}
            {...near}
            {...bending.onPoint(index)}
            sx={{ ...at(point), width: 12, height: 12, borderRadius: '50%', bgcolor: 'primary.main', border: 2, borderColor: 'background.paper', cursor: 'move', pointerEvents: 'all', touchAction: 'none', zIndex: 2, '@media (pointer: coarse)': { width: 24, height: 24 } }}
          />
        ))}
      </EdgeLabelRenderer>
    </>
  );
}

/** The answers of a person after which the agent goes along this line, on or back. */
function useAnswersAlong({ id, source, target, data }: EdgeProps): HumanRoute[] | undefined {
  const personId = goesBothWays({ data }) ? target : source;
  const person = useNodesStore(({ nodes }) => nodes.find(node => node.id === personId && node.type === 'human'));
  const answers = useEdgesStore(({ edges }) => person && waysOfAnswers(person, waysBetween(edges).filter(({ from }) => from === personId))
    .filter(({ ways }) => ways.some(({ edge }) => edge.id === id)).map(({ answer }) => answer).join());
  return answers === undefined ? undefined : answers.split(',').filter((answer): answer is HumanRoute => answer !== '');
}

/** From one step to the next, with the answer or the rule that leads there. */
export function StepWay(props: EdgeProps) {
  const { t } = useI18n();
  const rule = ruleInWords((props.data as WayData | undefined)?.condition, t);
  const answers = useAnswersAlong(props);
  return <Way {...props} sourcePosition={props.sourcePosition ?? Position.Bottom} says={rule ?? (answers && answersInWords(answers, t))} />;
}

/** To an app a step may use. It has no direction. */
export function AppWay(props: EdgeProps) {
  return <Way {...props} markerEnd={undefined} markerStart={undefined} isDashed />;
}

/** To a file a step reads or writes. */
export function FileWay(props: EdgeProps) {
  const { t } = useI18n();
  return <Way {...props} isDashed says={t(props.sourceHandleId?.startsWith('resource') ? 'agentEdit.way.reads' : 'agentEdit.way.writes')} />;
}
