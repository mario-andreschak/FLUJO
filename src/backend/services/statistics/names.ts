import type { Flow } from '@/shared/types/flow';
import { serviceNameOf } from '@/shared/types/model/serviceNames';
import { STATISTICS_THIS_MACHINE, type StatisticsDimension, type StatisticsRankingRow } from '@/shared/types/statistics';
import { createLogger } from '@/utils/logger';
import { distinctFlowNames, distinctModelNames, distinctNames } from '@/utils/shared/distinctNames';

const log = createLogger('backend/services/statistics/names');

type Known = Pick<StatisticsRankingRow, 'name' | 'billing'>;
const named = (names: ReadonlyMap<string, string>): Map<string, Known> => new Map([...names].map(([id, name]) => [id, { name }]));

async function savedFlows(): Promise<Flow[]> {
  const { flowService } = await import('@/backend/services/flow');
  return flowService.loadFlows();
}

/** Steps of many agents have the same name, so each also says whose it is. A copied agent shares the steps of the first. */
function stepNames(flows: readonly Flow[]): Map<string, string> {
  const agents = distinctFlowNames(flows);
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
    return new Map(models.map(model => [model.id, { name: names.get(model.id), billing: modelBilling(model) }]));
  },
  flows: async () => named(distinctFlowNames(await savedFlows())),
  subflows: async () => named(distinctFlowNames(await savedFlows())),
  nodes: async () => named(stepNames(await savedFlows())),
  async machines() {
    const { linkName, listLinks } = await import('@/backend/services/fleet/links');
    return named(new Map((await listLinks({ includeRevoked: true })).map(link => [link.machineId, linkName(link)])));
  },
};

/** Adds what the records do not hold: the name a thing has now, and how an AI model is paid. What is gone keeps its recorded name. */
export async function describedRows(dimension: StatisticsDimension, rows: StatisticsRankingRow[]): Promise<StatisticsRankingRow[]> {
  if (dimension === 'providers') return rows.map(row => ({ ...row, name: serviceNameOf(row.id) ?? row.name }));
  const read = KNOWN[dimension];
  if (!read || rows.every(({ id }) => id === STATISTICS_THIS_MACHINE)) return rows;
  try {
    const known = await read();
    return rows.map(row => ({ ...row, ...known.get(row.id) }));
  } catch (error) {
    log.warn('The names things have now could not be read', { dimension, error });
    return rows;
  }
}
