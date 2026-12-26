/** What a tool of FLUJO's own app does. */
interface FlujoToolFacts {
  /**
   * `looks`: finds, lists or checks something, so nobody is asked. `notes`: asked only in a chat that asks first.
   * The others are asked when it matters: something in FLUJO is another afterwards, an agent begins to work, or
   * something goes to another computer.
   */
  does: 'looks' | 'notes' | 'changes' | 'starts' | 'sends';
  /** The arguments that say what it is about, the first one that is there. */
  about?: readonly string[];
  /** The argument with the words a person should read before they say yes. */
  said?: string;
}

/**
 * Every tool of FLUJO's own app. One that is not here has no question in the words of a person, so the lists of
 * `flujoControlApi.ts` and the catalog `flujoTools.ts` do not compile without it.
 */
export const FLUJO_TOOLS = {
  list_flow_building_blocks: { does: 'looks' },
  get_flow_authoring_guide: { does: 'looks' },
  validate_flow_spec: { does: 'looks' },
  draft_flow: { does: 'looks' },
  draft_generated_flow: { does: 'looks' },
  suggest_tools_for_flow_step: { does: 'looks' },
  apply_tools_to_flow_step: { does: 'looks' },
  check_flow_plausibility: { does: 'looks' },
  find_mcp_server: { does: 'looks' },
  find_best_mcp_server: { does: 'looks' },
  read_persona_composition: { does: 'looks' },
  propose_ui_action: { does: 'looks' },
  list_flows: { does: 'looks' },
  discover_capabilities: { does: 'looks' },
  explain_flow: { does: 'looks' },
  read_flow: { does: 'looks' },
  list_flow_versions: { does: 'looks' },
  read_flow_version: { does: 'looks' },
  list_harness_targets: { does: 'looks' },
  read_harness_history: { does: 'looks' },
  list_mcp_servers: { does: 'looks' },
  list_mcp_server_tools: { does: 'looks' },
  list_models: { does: 'looks' },
  list_planned_executions: { does: 'looks' },
  list_conversations: { does: 'looks' },
  kv_get: { does: 'looks' },
  fleet_machines: { does: 'looks' },

  read_conversation: { does: 'notes', about: ['conversation'] },
  kv_set: { does: 'notes', about: ['name'], said: 'value' },
  create_ticket_for_human: { does: 'notes', about: ['title'], said: 'message' },

  create_flow: { does: 'changes', about: ['name'], said: 'description' },
  update_flow: { does: 'changes', about: ['flow'], said: 'description' },
  revert_flow: { does: 'changes', about: ['flow'] },
  delete_flow: { does: 'changes', about: ['flow'] },
  update_persona_composition: { does: 'changes', about: ['persona_id'] },
  configure_harness: { does: 'changes' },
  activate_harness_version: { does: 'changes' },
  install_mcp_server: { does: 'changes', about: ['serverName', 'source', 'name'], said: 'reason' },
  install_best_mcp_server: { does: 'changes', about: ['capability'] },
  restart_mcp_server: { does: 'changes', about: ['server'] },
  set_mcp_server_enabled: { does: 'changes', about: ['server'] },
  system_screenshot: { does: 'changes' },
  create_planned_execution: { does: 'changes', about: ['name'], said: 'prompt' },
  update_planned_execution: { does: 'changes', about: ['execution'], said: 'prompt' },
  delete_planned_execution: { does: 'changes', about: ['execution'] },
  clear_waiting_starts: { does: 'changes', about: ['execution'] },

  execute_flow: { does: 'starts', about: ['flow'], said: 'input' },
  run_planned_execution: { does: 'starts', about: ['execution'] },

  a2a_agents: { does: 'sends', about: ['name', 'registerUrl'] },
  a2a_invoke: { does: 'sends', about: ['peer'], said: 'message' },
  fleet_ask: { does: 'sends', about: ['machine'], said: 'message' },
  fleet_start_team: { does: 'sends', about: ['machine'], said: 'goal' },
  fleet_team: { does: 'sends', about: ['machine'], said: 'text' },
  fleet_copy: { does: 'sends', about: ['machine'] },
  fleet_remove: { does: 'sends', about: ['machine'] },
  fleet_power: { does: 'sends', about: ['machine'] },

  // Its question is the one of the tool it calls.
  call_mcp_tool: { does: 'changes', about: ['server'] },
} as const satisfies Record<string, FlujoToolFacts>;

export type FlujoTool = keyof typeof FLUJO_TOOLS;
/** The tools a person may be asked about. */
export type AskedFlujoTool = Exclude<{ [Tool in FlujoTool]: (typeof FLUJO_TOOLS)[Tool]['does'] extends 'looks' ? never : Tool }[FlujoTool], 'call_mcp_tool'>;

type Given = Readonly<Record<string, unknown>>;

const factsOf = (tool: string): FlujoToolFacts | undefined => (Object.hasOwn(FLUJO_TOOLS, tool) ? FLUJO_TOOLS[tool as FlujoTool] : undefined);

/** The same tool can only look, or do something, by what it is told. */
export function whatFlujoToolDoes(tool: string, given: Given): FlujoToolFacts['does'] {
  if ((tool === 'fleet_team' && given.action === 'status') || (tool === 'a2a_agents' && !given.registerUrl)) return 'looks';
  return factsOf(tool)?.does ?? 'changes';
}

export const isAskedFlujoTool = (tool: string): tool is AskedFlujoTool =>
  tool !== 'call_mcp_tool' && (factsOf(tool)?.does ?? 'looks') !== 'looks';

const wordsIn = (given: Given, names: readonly string[]): string | undefined =>
  names.map(name => given[name]).find((value): value is string => typeof value === 'string' && value.trim() !== '')?.trim();

/** Which agent, automation, app or machine a call names. An agent made or changed is named in its plan. */
export function flujoToolIsAbout(tool: string, given: Given): string | undefined {
  return wordsIn({ ...planIn(given), ...given }, factsOf(tool)?.about ?? []);
}

/** What the agent, the ticket or the other machine gets to read. */
export function flujoToolSays(tool: AskedFlujoTool, given: Given): string | undefined {
  const { said }: FlujoToolFacts = FLUJO_TOOLS[tool];
  return said && wordsIn({ ...planIn(given), ...given }, [said]);
}

const planIn = ({ spec }: Given): Given => (spec && typeof spec === 'object' && !Array.isArray(spec) ? spec as Given : {});
