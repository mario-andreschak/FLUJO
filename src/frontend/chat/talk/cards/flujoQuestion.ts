import type { useI18n } from '@/frontend/contexts/I18nContext';
import { whenText } from '@/frontend/utils/automationText';
import { flujoToolSays, type AskedFlujoTool } from '@/shared/flujoTools';
import type { TriggerConfig } from '@/shared/types/plannedExecution';

type Given = Readonly<Record<string, unknown>>;

/** A change of FLUJO itself, asked in the words of a person. */
export interface FlujoQuestion {
  title: string;
  /** What else is different after a yes. */
  lines: string[];
  /** What the agent, the ticket or the other machine gets to read. */
  said?: string;
}

const namesAsWritten = { agent: (id: string) => id, automation: (id: string) => id, app: (name: string) => name };

/** The automations tools take a whole start, or only its rhythm. */
function startIn({ trigger, cron }: Given): TriggerConfig | undefined {
  if (trigger && typeof trigger === 'object' && 'type' in trigger) return trigger as TriggerConfig;
  return typeof cron === 'string' ? { type: 'schedule', cron } : undefined;
}

const thingsIn = (given: Given): unknown[] => Array.isArray(given.items) ? given.items : [given];
const nameIn = (thing: unknown): string[] => {
  const name = thing && typeof thing === 'object' && 'name' in thing && thing.name;
  return typeof name === 'string' ? [name] : [];
};

export function flujoQuestionOf(tool: AskedFlujoTool, given: Given, about: string | undefined, i18n: ReturnType<typeof useI18n>): FlujoQuestion {
  const { t, formatList } = i18n;
  const values = { thing: about ?? t('flujo.asks.someone'), what: formatList(thingsIn(given).flatMap(nameIn)) };
  const said = flujoToolSays(tool, given);
  const start = startIn(given);
  const when = start && whenText(start, i18n, namesAsWritten);
  const who = typeof (given.flowId ?? given.flow) === 'string' ? [t('automations.form.choice', { what: t('chat.setup.who'), chosen: String(given.flowId ?? given.flow) })] : [];
  switch (tool) {
    case 'create_planned_execution':
      return given.enabled === false || !when
        ? { title: t('flujo.asks.create_planned_execution.off', values), lines: [...(when ? [when] : []), ...who], said }
        : { title: t('flujo.asks.create_planned_execution', { ...values, when }), lines: who, said };
    case 'update_planned_execution': {
      const lines = [...(when ? [when] : []), ...who];
      const isOnlySwitched = typeof given.enabled === 'boolean' && lines.length === 0 && !said;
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
