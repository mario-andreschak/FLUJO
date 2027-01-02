import type {
  StatisticsDetailKind,
  StatisticsDetailRequest,
  StatisticsDetailResponse,
  StatisticsDetailRow,
  StatisticsFilters,
  StatisticsSummary,
} from '@/shared/types/statistics';
import { cutToRange, totalsOf, type Range, type RangeDay } from './aggregation';
import { DayFolder, joinRun, runMoment, slotOf, type DayRecords, type RunPart } from './dayRecords';
import { dayRecords, eventsOf } from './days';
import { utcToday, type DayFiles } from './files';
import { describedDetails, withPartsOfAgents } from './names';
import { addTally, emptyTotals, numbersOf, summaryOf } from './numbers';
import type { RangeTotals } from './rangeTotals';
import {
  assertRequest,
  canonicalFilters,
  cursorAt,
  pageSize,
  readCursor,
  STATISTICS_DEFAULT_DETAIL_LIMIT,
} from './requests';
import { isFiltered, matchingCells, RUN_FILTERS, runMatches } from './selection';

interface Entry { timestamp: string; id: string; row: StatisticsDetailRow }
type Place = Pick<Entry, 'timestamp' | 'id'>;

const compareText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const newestFirst = (left: Place, right: Place): number =>
  compareText(right.timestamp, left.timestamp) || compareText(left.id, right.id);

const COUNT_OF: Record<StatisticsDetailKind, (summary: StatisticsSummary) => number> = {
  runs: summary => summary.runs,
  tools: summary => summary.toolCalls,
  subflows: summary => summary.subflowCalls,
};

/** The days of a range with their runs, each run with everything it did in the range. */
class RunsOfRange {
  private readonly records = new Map<string, Promise<DayRecords>>();

  constructor(
    private readonly range: Range & { totals: RangeTotals },
    private readonly filters: StatisticsFilters,
  ) {}

  async matchingOn(day: RangeDay): Promise<{ runs: RunPart[]; names: DayRecords['names'] }> {
    const { runs, names } = await this.recordsOf(day);
    const whole = await Promise.all(runs.map(run => this.wholeRun(run)));
    return { runs: whole.filter(run => runMatches(run, this.filters)), names };
  }

  private recordsOf(day: RangeDay): Promise<DayRecords> {
    let records = this.records.get(day.files.day);
    if (!records) {
      const wanted = { filters: this.filters, runs: this.range.totals.daysOfRun };
      records = dayRecords(this.range.directory, day.files, wanted).then(all => cutToRange(all, day));
      this.records.set(day.files.day, records);
    }
    return records;
  }

  private async wholeRun(run: RunPart): Promise<RunPart> {
    const itsDays = this.range.totals.daysOfRun.get(run.id);
    if (!itsDays) return run;
    const parts = await Promise.all(this.range.days
      .filter(({ files }) => itsDays.includes(files.day))
      .map(async day => (await this.recordsOf(day)).runs.filter(({ id }) => id === run.id)));
    const found = parts.flat();
    return found.length > 0 ? joinRun(found) : run;
  }
}

function runEntry(run: RunPart, moment: string, day: string, names: DayRecords['names'], filters: StatisticsFilters): Entry {
  const totals = emptyTotals();
  for (const cell of matchingCells(run, filters)) addTally(totals, cell);
  const numbers = numbersOf(totals);
  const { head, finished } = run;
  const durationMs = finished?.ms ?? run.paused?.ms;
  const agent = RUN_FILTERS.flowIds(run);
  const agentName = agent && names.flows?.[agent];
  return {
    timestamp: moment,
    id: run.id,
    row: {
      kind: 'run',
      runId: run.id,
      day,
      timestamp: moment,
      ...(head.persona ? { personaAttribution: { ...head.persona } } : {}),
      ...(head.source ? { source: head.source } : {}),
      ...(agent ? { flowId: agent, ...(agentName ? { flowName: agentName } : {}) } : {}),
      ...(head.plannedExecution ? { plannedExecutionId: head.plannedExecution } : {}),
      ...(head.parentRunId ? { parentRunId: head.parentRunId } : {}),
      ...(head.revision ? { revisionId: head.revision } : {}),
      ...(finished ? { outcome: finished.outcome } : {}),
      status: finished?.outcome ?? (run.paused ? 'paused' : 'incomplete'),
      ...(finished?.errorClass ? { errorClass: finished.errorClass } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      providerAttempts: numbers.providerAttempts,
      nodeVisits: numbers.nodeVisits,
      toolCalls: numbers.toolCalls,
      toolFailures: numbers.toolFailures,
      subflowCalls: numbers.subflowCalls,
      totalTokens: numbers.usage.totalTokens,
    },
  };
}

async function* runEntries(range: Range, runs: RunsOfRange, day: RangeDay, filters: StatisticsFilters): AsyncGenerator<Entry> {
  const { runs: matching, names } = await runs.matchingOn(day);
  for (const run of matching) {
    const moment = runMoment(run);
    if (!moment || Date.parse(moment) < day.from || Date.parse(moment) >= day.to) continue;
    yield runEntry(run, moment, range.local.dayOf(slotOf(moment))!, names, filters);
  }
}

async function* callEntries(
  range: Range, runs: RunsOfRange, day: RangeDay, filters: StatisticsFilters, kind: 'tools' | 'subflows',
): AsyncGenerator<Entry> {
  const matching = new Set((await runs.matchingOn(day)).runs.map(run => run.id));
  for await (const event of eventsOf(range.directory, day.files.day)) {
    if (event.type !== (kind === 'tools' ? 'tool.invocation' : 'subflow.invocation')) continue;
    const moment = Date.parse(event.timestamp);
    if (moment < day.from || moment >= day.to || !matching.has(event.runId)) continue;
    const folder = new DayFolder();
    folder.add(event);
    if (matchingCells(folder.day.runs[0], filters).length === 0) continue;
    const common = {
      runId: event.runId,
      timestamp: event.timestamp,
      ...(event.invocationId ? { invocationId: event.invocationId } : {}),
      ...(event.node ? { nodeId: event.node.id } : {}),
      ...(event.errorClass ? { errorClass: event.errorClass } : {}),
      durationMs: event.durationMs,
    };
    const row: StatisticsDetailRow = event.type === 'tool.invocation' ? {
      kind: 'tool',
      ...common,
      outcome: event.outcome,
      toolId: event.tool.id,
      ...(event.tool.name ? { toolName: event.tool.name } : {}),
      toolKind: event.tool.kind,
      ...(event.provider ? { providerId: event.provider.id } : {}),
      ...(event.machineId ? { machineId: event.machineId } : {}),
      ...(event.payload?.requestBytes !== undefined ? { requestBytes: event.payload.requestBytes } : {}),
      ...(event.payload?.responseBytes !== undefined ? { responseBytes: event.payload.responseBytes } : {}),
      ...(event.payload?.requestCategory ? { requestCategory: event.payload.requestCategory } : {}),
      ...(event.payload?.responseCategory ? { responseCategory: event.payload.responseCategory } : {}),
      ...(event.cacheOutcome ? { cacheOutcome: event.cacheOutcome } : {}),
    } : {
      kind: 'subflow',
      ...common,
      outcome: event.outcome,
      ...(event.childRunId ? { childRunId: event.childRunId } : {}),
      subflowId: event.subflow.id,
      ...(event.subflow.name ? { subflowName: event.subflow.name } : {}),
      mode: event.mode,
      ...(event.waitMs !== undefined ? { waitMs: event.waitMs } : {}),
    };
    yield { timestamp: event.timestamp, id: event.eventId, row };
  }
}

const hasRecords = (files: DayFiles): boolean => Boolean(files.recordStamp || files.packed);

/** The day from which on every single call can be shown, when some of the range made room on the disk. */
function recordsFrom({ days, known }: Range): string | undefined {
  const lastGone = days.findLast(({ files }) => !hasRecords(files))?.files.day;
  return lastGone && (known.find(files => files.day > lastGone && hasRecords(files))?.day ?? utcToday());
}

/**
 * Single runs, tool calls or helper calls, newest first. The range is added up
 * for the total; then days are read one after another until the page is full.
 * Rows hold metadata only: no prompts, arguments or results.
 */
export async function statisticsDetails(request: StatisticsDetailRequest): Promise<StatisticsDetailResponse> {
  assertRequest(request);
  const { kind } = request;
  const filters = await withPartsOfAgents(canonicalFilters(request.filters));
  const limit = pageSize(request.limit, STATISTICS_DEFAULT_DETAIL_LIMIT);
  const range = await totalsOf({ ...request, filters }, []);
  const runs = new RunsOfRange(range, filters);
  const cursor = request.cursor === undefined ? undefined : readCursor<string>(request.cursor, 'string');
  const shown = cursor && { timestamp: cursor[0], id: cursor[1] };

  const entries: Entry[] = [];
  for (const day of range.days.toReversed()) {
    if (entries.length > limit) break;
    if (shown && day.from > Date.parse(shown.timestamp)) continue;
    if (isFiltered(filters) && !range.totals.activeDays.has(day.files.day)) continue;
    const ofDay: Entry[] = [];
    const all = kind === 'runs' ? runEntries(range, runs, day, filters) : callEntries(range, runs, day, filters, kind);
    for await (const entry of all) if (!shown || newestFirst(entry, shown) > 0) ofDay.push(entry);
    entries.push(...ofDay.sort(newestFirst));
  }
  const page = entries.slice(0, limit);
  const last = page.at(-1);
  const completeFrom = kind === 'runs' ? undefined : recordsFrom(range);
  return {
    range: { ...request.range },
    filters: canonicalFilters(request.filters),
    kind,
    limit,
    rows: await describedDetails(page.map(({ row }) => row)),
    ...(last && entries.length > limit ? { nextCursor: cursorAt(last.timestamp, last.id) } : {}),
    total: COUNT_OF[kind](summaryOf(range.totals.total)),
    ...(completeFrom ? { recordsFrom: completeFrom } : {}),
  };
}
