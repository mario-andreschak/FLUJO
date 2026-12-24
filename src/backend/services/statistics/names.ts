import type { ModelAllowance } from '@/shared/types/model/allowance';
import { STATISTICS_THIS_MACHINE, type StatisticsDimension, type StatisticsRankingRow } from '@/shared/types/statistics';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/statistics/names');

export async function allowanceRows(): Promise<ModelAllowance[] | null> {
  try {
    const { workspaceAllowance } = await import('@/backend/services/model/allowance');
    return (await workspaceAllowance()).models;
  } catch (error) {
    log.warn('What is left of the plans could not be read', { error });
    return null;
  }
}

/** The names machines have now; one that is no longer linked keeps its id. */
async function machineNames(): Promise<Map<string, string>> {
  try {
    const { linkName, listLinks } = await import('@/backend/services/fleet/links');
    return new Map((await listLinks({ includeRevoked: true })).map(link => [link.machineId, linkName(link)]));
  } catch (error) {
    log.warn('The names of the machines could not be read', { error });
    return new Map();
  }
}

/** Adds what the records do not hold: how an AI model is paid, and what a machine is called. */
export async function describedRows(
  dimension: StatisticsDimension, rows: StatisticsRankingRow[], known?: ModelAllowance[] | null,
): Promise<StatisticsRankingRow[]> {
  if (dimension === 'models' && rows.length > 0) {
    const models = known === undefined ? await allowanceRows() : known;
    const billing = new Map(models?.map(model => [model.modelId, model.billing]));
    return rows.map(row => ({ ...row, ...(billing.get(row.id) ? { billing: billing.get(row.id) } : {}) }));
  }
  if (dimension === 'machines' && rows.some(row => row.id !== STATISTICS_THIS_MACHINE)) {
    const names = await machineNames();
    return rows.map(row => ({ ...row, ...(names.has(row.id) ? { name: names.get(row.id) } : {}) }));
  }
  return rows;
}
