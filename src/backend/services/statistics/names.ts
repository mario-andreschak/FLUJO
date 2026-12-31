import type { AiPayment } from '@/shared/fleetModels';
import type { Flow } from '@/shared/types/flow';
import { connectionOf } from '@/shared/types/model/connection';
import { serviceNameOf } from '@/shared/types/model/serviceNames';
import { STATISTICS_THIS_MACHINE, type StatisticsDetailRow, type StatisticsDimension, type StatisticsFilters, type StatisticsRankingRow } from '@/shared/types/statistics';
import { loadEnabledAccounts } from '@/backend/services/accounts/store';
import { readTrashItems } from '@/backend/services/trash';
import { createLogger } from '@/utils/logger';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { distinctModelNames, distinctNames } from '@/utils/shared/distinctNames';
import { listWorkspaces, runWithWorkspace } from '@/utils/workspace';
import { sumOf } from './numbers';
import type { TotalsRow } from './rangeTotals';

const log = createLogger('backend/services/statistics/names');

type Known = Pick<StatisticsRankingRow, 'name' | 'billing' | 'paidBy' | 'since' | 'isGone'>;
const EVERY_DAY = { from: '0001-01-01', to: '9999-12-31' };
const named = (names: ReadonlyMap<string, string>): Map<string, Known> => new Map([...names].map(([id, name]) => [id, { name }]));

const savedFlows = async (): Promise<Flow[]> => (await import('@/backend/services/flow')).flowService.loadFlows();

/** The agents with their names, an agent with memory once. Each of its inner parts has the name of the whole. */
async function agentNames(flows: readonly Flow[]): Promise<Map<string, string>> {
  const { listPersonas } = await import('@/backend/services/enduringAgents/store');
  const agents: Array<Pick<Flow, 'id' | 'name' | 'folder'>> = [...agentsToChoose(flows), ...await listPersonas()];
  const names = distinctNames(agents, ({ name }) => name, [({ folder }) => folder]);
  return new Map([
    ...names,
    ...flows.flatMap(({ id, name, personaOwnership }): Array<[string, string]> => personaOwnership ? [[id, names.get(personaOwnership.personaId) ?? name]] : []),
  ]);
}

/** Each inner part of an agent with memory, and that agent. */
async function wholeOfParts(): Promise<Array<[part: string, whole: string]>> {
  const live = await savedFlows();
  const trashedIds = new Set((await readTrashItems({ kind: 'persona' })).map(({ itemId }) => itemId));
  const trashed = trashedIds.size > 0
    ? (await (await import('@/utils/storage/backend')).listCollectionItems<Flow>('flows').catch(() => []))
      .filter(({ personaOwnership }) => personaOwnership && trashedIds.has(personaOwnership.personaId))
    : [];
  return [...live, ...trashed].flatMap(({ id, personaOwnership }): Array<[string, string]> =>
    personaOwnership ? [[id, personaOwnership.personaId]] : []);
}

const BILLING_THERE: Record<AiPayment, Known['billing']> = { claude: 'subscription', chatgpt: 'subscription', google: 'subscription', perUse: 'api', nothing: 'local' };

/** Steps of many agents have the same name, so each also says whose it is. A copied agent shares the steps of the first. */
async function stepNames(flows: readonly Flow[]): Promise<Map<string, string>> {
  const agents = await agentNames(flows);
  const places = flows.flatMap(({ id, nodes }) =>
    [...distinctNames(nodes, node => node.data.label)].map(([step, name]) => ({ step, name, agent: agents.get(id) })));
  return new Map([...Map.groupBy(places, ({ step }) => step)].map(([step, [first, ...copies]]) =>
    [step, `${first.name} · ${first.agent}${copies.length > 0 ? ` +${copies.length}` : ''}`]));
}

/** What is known now about the things rows are about, each with a name that means only this one. */
const KNOWN: Partial<Record<StatisticsDimension, () => Promise<Map<string, Known>>>> = {
  async models() {
    const [{ modelService }, { modelBilling }] = await Promise.all([
      import('@/backend/services/model'), import('@/backend/services/model/allowance/projection'),
    ]);
    const models = await modelService.loadModels();
    const names = distinctModelNames(models);
    return new Map(models.map(model => {
      const connection = connectionOf(model);
      const paid = connection.kind === 'machine'
        ? { billing: connection.payment && BILLING_THERE[connection.payment], paidBy: connection.name }
        : { billing: modelBilling(model) };
      return [model.id, { name: names.get(model.id), ...paid }];
    }));
  },
  flows: async () => named(await agentNames(await savedFlows())),
  subflows: async () => named(await agentNames(await savedFlows())),
  nodes: async () => named(await stepNames(await savedFlows())),
  async personas() {
    const { listPersonas } = await import('@/backend/services/enduringAgents/store');
    return named(new Map((await listPersonas()).map(({ id, name }) => [id, name])));
  },
  async plannedExecutions() {
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    return named(new Map((await getSchedulerService().listConfigs()).map(({ id, name }) => [id, name])));
  },
  async people() {
    const accounts = await loadEnabledAccounts();
    return named(new Map(accounts?.users.map(({ id, displayName }) => [id, displayName])));
  },
  async machines() {
    const { linkName, listLinks } = await import('@/backend/services/fleet/links');
    return named(new Map((await listLinks({ includeRevoked: true })).map(link => [link.machineId, linkName(link)])));
  },
  /** Looks at every day, so what a version is called never depends on the days somebody asks for. */
  async revisions() {
    const { totalsOf } = await import('./aggregation');
    const { totals } = await totalsOf({ range: EVERY_DAY }, ['revisions']);
    return new Map(totals.rows('revisions').map(({ id, name }) => [id, name ? { name } : { since: totals.versionDays.get(id) }]));
  },
};

const TRASH_KINDS: Partial<Record<StatisticsDimension, string[]>> = {
  flows: ['flow', 'persona'], subflows: ['flow', 'persona'], models: ['model'], personas: ['persona'], plannedExecutions: ['automation'],
};

/** What can be looked up here, and the last name of what was deleted. */
async function knownHere(dimension: StatisticsDimension): Promise<Map<string, Known>> {
  try {
    const deleted = (await Promise.all((TRASH_KINDS[dimension] ?? []).map(kind => readTrashItems({ kind })))).flat();
    const gone = deleted.toReversed().map(({ itemId, label }): [string, Known] => [itemId, { name: label, isGone: true }]);
    return new Map([...gone, ...await KNOWN[dimension]?.() ?? []]);
  } catch (error) {
    log.warn('The names things have now could not be read', { dimension, error });
    return new Map();
  }
}

async function inWorkspaces<T>(everyWorkspace: boolean | undefined, read: () => Promise<Iterable<T>>): Promise<T[]> {
  if (!everyWorkspace) return [...await read()];
  return (await Promise.all((await listWorkspaces()).map(({ name }) => runWithWorkspace(name, read)))).flatMap(found => [...found]);
}

const knownNow = async (dimension: StatisticsDimension, everyWorkspace?: boolean): Promise<Map<string, Known>> => {
  const entries = await inWorkspaces(everyWorkspace, () => knownHere(dimension));
  return new Map([...entries.filter(([, known]) => known.isGone), ...entries.filter(([, known]) => !known.isGone)]);
};

async function wholeNow(everyWorkspace?: boolean): Promise<Map<string, string>> {
  try {
    return new Map(await inWorkspaces(everyWorkspace, wholeOfParts));
  } catch (error) {
    log.warn('The parts of agents with memory could not be read', error);
    return new Map();
  }
}

/** What the inner parts of an agent with memory did counts for that agent, in one row. */
export async function rowsOfAgents(dimension: StatisticsDimension, rows: readonly TotalsRow[], everyWorkspace?: boolean): Promise<readonly TotalsRow[]> {
  if (dimension !== 'flows' && dimension !== 'subflows') return rows;
  const whole = await wholeNow(everyWorkspace);
  return [...Map.groupBy(rows, ({ id }) => whole.get(id) ?? id)].map(([id, parts]) =>
    parts[0].id === id && parts.length === 1 ? parts[0] : { id, totals: sumOf(parts.map(({ totals }) => totals)) });
}

/** Who asks for an agent with memory means everything its inner parts did. */
export async function withPartsOfAgents(filters: StatisticsFilters): Promise<StatisticsFilters> {
  const { flowIds, subflowIds } = filters;
  if (!flowIds && !subflowIds) return filters;
  const whole = [...await wholeNow()];
  const withParts = (ids: readonly string[]) => [...new Set([...ids, ...whole.flatMap(([part, agent]) => ids.includes(agent) ? [part] : [])])].sort();
  return { ...filters, ...(flowIds ? { flowIds: withParts(flowIds) } : {}), ...(subflowIds ? { subflowIds: withParts(subflowIds) } : {}) };
}

/** Adds what the records do not hold: the name a thing has now, and how an AI model is paid. What is gone keeps its recorded name. */
export async function describedRows<Row extends Pick<StatisticsRankingRow, 'id' | 'name'>>(
  dimension: StatisticsDimension, rows: readonly Row[], everyWorkspace?: boolean,
): Promise<Array<Row & Known>> {
  if (dimension === 'providers') return rows.map(row => ({ ...row, name: serviceNameOf(row.id) ?? row.name }));
  if (rows.every(({ id }) => id === STATISTICS_THIS_MACHINE)) return [...rows];
  if (dimension === 'revisions' && rows.every(({ name }) => name)) return [...rows];
  const known = await knownNow(dimension, everyWorkspace);
  return rows.map(row => ({ ...row, ...known.get(row.id) }));
}

/** The rows with one of the words in their name or id; all of them without any word. */
export async function foundRows<Row extends Pick<StatisticsRankingRow, 'id' | 'name'>>(
  dimension: StatisticsDimension, rows: readonly Row[], search: readonly string[], everyWorkspace?: boolean,
): Promise<readonly Row[]> {
  if (search.length === 0) return rows;
  const words = search.map(text => text.toLowerCase());
  return (await describedRows(dimension, rows, everyWorkspace)).filter(({ id, name = '' }) =>
    words.some(word => name.toLowerCase().includes(word) || id.toLowerCase().includes(word)));
}

/** Single runs and helper calls carry the same names as the tables. */
export async function describedDetails(rows: StatisticsDetailRow[]): Promise<StatisticsDetailRow[]> {
  if (rows.every(({ kind }) => kind === 'tool')) return rows;
  const [agents, whole] = await Promise.all([knownNow('flows'), wholeNow()]);
  const nameOf = (id = '') => agents.get(whole.get(id) ?? id)?.name;
  return rows.map((row) => {
    if (row.kind === 'run') return { ...row, flowName: nameOf(row.flowId) ?? row.flowName };
    return row.kind === 'subflow' ? { ...row, subflowName: nameOf(row.subflowId) ?? row.subflowName } : row;
  });
}
