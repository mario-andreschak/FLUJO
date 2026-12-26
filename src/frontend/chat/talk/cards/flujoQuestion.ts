import type { useI18n } from '@/frontend/contexts/I18nContext';
import { whenText } from '@/frontend/utils/automationText';
import { flujoToolSays, type AskedFlujoTool } from '@/shared/flujoTools';
import type { AskedCall } from '@/shared/types/approval';

type Given = Readonly<Record<string, unknown>>;

/** A change of FLUJO itself, asked in the words of a person. */
export interface FlujoQuestion {
  title: string;
  /** What else is different after a yes. */
  lines: string[];
  /** What the agent, the ticket or the other machine gets to read. */
  said?: string;
}

/** The server has put the names into the start. */
const namesInIt = { agent: () => undefined, automation: () => undefined, app: (name: string) => name };

const thingsIn = (given: Given): unknown[] => Array.isArray(given.items) ? given.items : [given];
const nameIn = (thing: unknown): string[] => {
  const name = thing && typeof thing === 'object' && 'name' in thing && thing.name;
  return typeof name === 'string' ? [name] : [];
};

export function flujoQuestionOf(tool: AskedFlujoTool, given: Given, { about, who: worker, start }: AskedCall, i18n: ReturnType<typeof useI18n>): FlujoQuestion {
  const { t, formatList } = i18n;
  const values = { thing: about ?? t('flujo.asks.someone'), what: formatList(thingsIn(given).flatMap(nameIn)) };
  const said = flujoToolSays(tool, given);
  const when = start && whenText(start, i18n, namesInIt);
  const who = worker ? [t('automations.form.choice', { what: t('chat.setup.who'), chosen: worker })] : [];
  switch (tool) {
    case 'create_planned_execution':
      if (given.enabled === false) return { title: t('flujo.asks.create_planned_execution.off', values), lines: [...(when ? [when] : []), ...who], said };
      return !when
        ? { title: t('flujo.asks.create_planned_execution.start', values), lines: who, said }
        : { title: t('flujo.asks.create_planned_execution', { ...values, when }), lines: who, said };
    case 'update_planned_execution': {
      const lines = [...(when ? [when] : []), ...who];
      const isOnlySwitched = typeof given.enabled === 'boolean' && Object.keys(given).every(key => key === 'enabled' || key === 'execution');
      const switched = given.enabled ? 'flujo.asks.update_planned_execution.on' : 'flujo.asks.update_planned_execution.off';
      if (isOnlySwitched) return { title: t(switched, values), lines };
      const isSwitchedToo = typeof given.enabled === 'boolean' ? [t(given.enabled ? 'flujo.asks.alsoOn' : 'flujo.asks.alsoOff')] : [];
      return { title: t('flujo.asks.update_planned_execution', values), lines: [...lines, ...isSwitchedToo], said };
    }
    case 'set_mcp_server_enabled':
      return { title: t(given.enabled === false ? 'flujo.asks.set_mcp_server_enabled.off' : 'flujo.asks.set_mcp_server_enabled', values), lines: [] };
    case 'fleet_power':
      return { title: t(given.action === 'sleep' ? 'flujo.asks.fleet_power.sleep' : 'flujo.asks.fleet_power', values), lines: [] };
    case 'fleet_copy':
      return { title: t('flujo.asks.fleet_copy', values), lines: given.with_keys === true ? [t('flujo.asks.withKeys')] : [] };
    default:
      return { title: t(`flujo.asks.${tool}`, values), lines: [], said };
  }
}
