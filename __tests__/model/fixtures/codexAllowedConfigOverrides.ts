const CODEX_0_180_ALLOWED_CONFIG_OVERRIDE_PATHS = new Set([
  'analytics.enabled',
  'approval_policy',
  'check_for_update_on_startup',
  'cli_auth_credentials_store',
  'features.analytics_plan_history',
  'features.apps',
  'features.auth_elicitation',
  'features.browser_use',
  'features.browser_use_external',
  'features.browser_use_full_cdp_access',
  'features.code_mode',
  'features.code_mode_host',
  'features.computer_use',
  'features.default_mode_request_user_input',
  'features.enable_request_compression',
  'features.goals',
  'features.hooks',
  'features.image_generation',
  'features.in_app_browser',
  'features.memories',
  'features.multi_agent',
  'features.multi_agent_v2',
  'features.plugins',
  'features.shell_tool',
  'features.skill_search',
  'features.sleep_tool',
  'features.tool_call_mcp_elicitation',
  'features.tool_suggest',
  'features.unbounded_connection_retries',
  'features.unified_exec',
  'features.view_image',
  'features.workspace_dependencies',
  'forced_login_method',
  'history.persistence',
  'model_catalog_json',
  'model_provider',
  'model_providers.inventory.base_url',
  'model_providers.inventory.name',
  'model_providers.inventory.request_max_retries',
  'model_providers.inventory.requires_openai_auth',
  'model_providers.inventory.stream_max_retries',
  'model_providers.inventory.supports_websockets',
  'model_providers.inventory.wire_api',
  'model_reasoning_effort',
  'project_doc_max_bytes',
  'project_root_markers',
  'projects.*.trust_level',
  'sandbox_workspace_write.network_access',
  'service_tier',
  'tools.experimental_request_user_input.enabled',
  'web_search',
]);

function normalizedOverridePath(value: string): string {
  const key = value.slice(0, value.indexOf('='));
  return /^projects\..+\.trust_level$/.test(key) ? 'projects.*.trust_level' : key;
}

export function expectCodexConfigOverridesAllowed(args: readonly string[]): void {
  const paths = args.flatMap((arg, index) => (
    (arg === '-c' || arg === '--config') && typeof args[index + 1] === 'string'
      ? [normalizedOverridePath(args[index + 1])]
      : []
  ));
  expect(paths.filter(path => !CODEX_0_180_ALLOWED_CONFIG_OVERRIDE_PATHS.has(path))).toEqual([]);
}
