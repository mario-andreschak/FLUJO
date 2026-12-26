import type { AiPayment } from '@/shared/fleetModels';
import type { Flow } from '@/shared/types/flow';
import { connectionOf } from '@/shared/types/model/connection';
import { serviceNameOf } from '@/shared/types/model/serviceNames';
import { STATISTICS_THIS_MACHINE, type StatisticsDetailRow, type StatisticsDimension, type StatisticsRankingRow } from '@/shared/types/statistics';
import { loadEnabledAccounts } from '@/backend/services/accounts/store';
import { readTrashItems } from '@/backend/services/trash';
import { createLogger } from '@/utils/logger';
import { distinctModelNames, distinctNames } from '@/utils/shared/distinctNames';
import { listWorkspaces, runWithWorkspace } from '@/utils/workspace';

const log = createLogger('backend/services/statistics/names');

type Known = Pick<StatisticsRankingRow, 'name' | 'billing' | 'paidBy' | 'since' | 'isGone'>;
const EVERY_DAY = { from: '0001-01-01', to: '9999-12-31' };
const named = (names: ReadonlyMap<string, string>): Map<string, Known> => new Map([...names].map(([id, name]) => [id, { name }]));

/** The agents, each inner part of one with memory under the name of the whole. */
async function savedFlows(): Promise<Flow[]> {
  const [{ flowService }, { listPersonas }] = await Promise.all([import('@/backend/services/flow'), import('@/backend/services/enduringAgents/store')]);
  const [flows, withMemory] = await Promise.all([flowService.loadFlows(), listPersonas()]);
  const names = new Map(withMemory.map(({ id, name }) => [id, name]));
  return flows.map(flow => {
    const whole = names.get(flow.personaOwnership?.personaId ?? '');
    return whole ? { ...flow, name: flow.personaOwnership?.kind === 'core' ? whole : `${whole} · ${flow.name}` } : flow;
  });
}

const BILLING_THERE: Record<AiPayment, Known['billing']> = { claude: 'subscription', chatgpt: 'subscription', google: 'subscription', perUse: 'api', nothing: 'local' };

const agentNames = (flows: readonly Flow[]) => distinctNames(flows, ({ name }) => name, [({ folder }) => folder]);

/** Steps of many agents have the same name, so each also says whose it is. A copied agent shares the steps of the first. */
function stepNames(flows: readonly Flow[]): Map<string, string> {
  const agents = agentNames(flows);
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
  flows: async () => named(agentNames(await savedFlows())),
  subflows: async () => named(agentNames(await savedFlows())),
  nodes: async () => named(stepNames(await savedFlows())),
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

const TRASH_KIND: Partial<Record<StatisticsDimension, string>> = {
  flows: 'flow', subflows: 'flow', models: 'model', personas: 'persona', plannedExecutions: 'automation',
};

/** What can be looked up here, and the last name of what was deleted. */
async function knownHere(dimension: StatisticsDimension): Promise<Map<string, Known>> {
  try {
    const kind = TRASH_KIND[dimension];
    const deleted = kind ? await readTrashItems({ kind }) : [];
    const gone = deleted.toReversed().map(({ itemId, label }): [string, Known] => [itemId, { name: label, isGone: true }]);
    return new Map([...gone, ...await KNOWN[dimension]?.() ?? []]);
  } catch (error) {
    log.warn('The names things have now could not be read', { dimension, error });
    return new Map();
  }
}

async function knownNow(dimension: StatisticsDimension, everyWorkspace?: boolean): Promise<Map<string, Known>> {
  if (!everyWorkspace) return knownHere(dimension);
  const known = await Promise.all((await listWorkspaces()).map(({ name }) => runWithWorkspace(name, () => knownHere(dimension))));
  return new Map(known.flatMap(names => [...names]));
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
  const agents = await knownNow('flows');
  return rows.map((row) => {
    if (row.kind === 'run') return { ...row, flowName: agents.get(row.flowId ?? '')?.name ?? row.flowName };
    return row.kind === 'subflow' ? { ...row, subflowName: agents.get(row.subflowId)?.name ?? row.subflowName } : row;
  });
}
