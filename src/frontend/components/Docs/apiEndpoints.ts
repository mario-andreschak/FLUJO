/**
 * Curated reference for FLUJO's HTTP API surface (#5).
 *
 * Hand-maintained (not generated) so each endpoint carries a human summary,
 * its parameters, and its response shape. SECURITY: this content is rendered in
 * the browser — never document request/response fields that would leak secrets
 * (API keys, encryption passwords, OAuth tokens). Endpoints that handle secrets
 * carry an explicit note instead.
 */
import { FLOWSPEC_DOC } from '@/utils/shared/flowSpecDoc';
import type { TranslationKey } from '@/frontend/i18n/messages';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';

export interface ApiParam {
  name: string;
  type: string;
  required?: boolean;
  description: string;
  descriptionKey?: TranslationKey;
}

export interface ApiEndpoint {
  method: HttpMethod;
  /** Additional methods served by the same handler (shown as extra chips). */
  alsoMethods?: HttpMethod[];
  path: string;
  summary: string;
  summaryKey?: TranslationKey;
  /** Label for the `params` list, e.g. "Body" or "Query". */
  paramsLabel?: 'Body' | 'Query' | 'Form data';
  params?: ApiParam[];
  /** A write that takes no request body states it explicitly (#1278). */
  requestBody?: 'none';
  /** Short description of the success response shape. */
  response?: string;
  responseKey?: TranslationKey;
  /** Caveats — especially secret-handling notes. */
  notes?: string[];
  noteKeys?: TranslationKey[];
  /**
   * Long-form reference text (e.g. a request-format specification), rendered as a
   * preformatted monospace block below the endpoint.
   */
  details?: string;
}

export interface ApiGroup {
  id: string;
  name: string;
  description: string;
  endpoints: ApiEndpoint[];
}

/**
 * Render an endpoint for the selected workspace without URL-normalizing path
 * placeholders such as `{conversationId}`. Default-workspace keeps the legacy
 * compact spelling; sibling workspaces are always explicit so a copied example
 * cannot silently fall back to default-workspace.
 */
export function workspaceAwareEndpointPath(path: string, workspace: string): string {
  if (!workspace || workspace === 'default-workspace') return path;
  const hashAt = path.indexOf('#');
  const beforeHash = hashAt >= 0 ? path.slice(0, hashAt) : path;
  const hash = hashAt >= 0 ? path.slice(hashAt) : '';
  const separator = beforeHash.includes('?') ? '&' : '?';
  return `${beforeHash}${separator}workspace=${encodeURIComponent(workspace)}${hash}`;
}

/** Header form for SDKs whose base URL cannot safely carry a query string. */
export function workspaceHeaderForReference(workspace: string): string | null {
  return !workspace || workspace === 'default-workspace'
    ? null
    : `x-flujo-workspace: ${workspace}`;
}

const KEY_STAYS_HOME = 'A stored key, also a workspace variable that saved models use, stays at the address and provider it was saved for: at another one the rest is saved and ApiKey comes back empty. Send keyChosenHere: true when the person chose the variable for this address.';

const CHAT_IN_FOLDER_EXAMPLE = `Start a chat that works in a folder (JavaScript in Node.js on the computer running FLUJO)

const post = async (path, body) => {
  const response = await fetch('http://localhost:4200' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(answer.error));
  return answer;
};

const models = await (await fetch('http://localhost:4200/api/model')).json();

// 1. An agent with one AI and the apps it may use. Nothing is saved yet.
const { conversationId, flow } = await post('/api/flow/quick-chat', {
  modelId: models[0].id,
  servers: [{ name: 'filesystem' }],
});

// 2. The chat.
await post('/v1/chat/conversations', {
  id: conversationId, title: 'Explain the project', flowId: flow.id, flowSnapshot: flow,
});

// 3. Its folder: a project in FLUJO or a git worktree of one.
await post('/api/projects', { action: 'bindChat', conversationId, path: 'C:/Projects/my-app' });

// 4. A message. Send step 4 again for every further message.
const answer = await post('/v1/chat/completions', {
  model: 'flow-Quick Chat',
  messages: [{ role: 'user', content: 'What does this project do?' }],
  metadata: { conversationId, appendMessages: 'true' },
});
console.log(answer.choices[0].message.content);`;

const THINKING_NOTE = 'How much the AI thinks: a request to an AI itself can say it with reasoning_effort, reasoning.effort or output_config.effort. FLUJO takes the nearest level this AI is known to have. When it is not known to have any, or refuses the level, the AI answers as it is set in FLUJO and the response header x-flujo-ignored-settings names the setting. An agent and a fallback policy always answer as they are set in FLUJO.';
const FORMAT_NOTE = 'An answer as JSON: FLUJO tells an AI asked directly in words which JSON the program wants. It also hands a strict schema to an AI that is known to keep to one, unless the request offers tools. FLUJO does not check the answer. An agent is not told.';

const CURATED_GROUPS: ApiGroup[] = [
  {
    id: 'workspaces',
    name: 'Workspaces',
    description: 'Installation-wide workspace administration. Logical workspaces are not separate user accounts.',
    endpoints: [
      { method: 'GET', path: '/api/workspaces', summary: 'List available workspaces and the default workspace.', response: '{ workspaces, defaultWorkspace }', notes: ['Returns 503 while the workspace layout is unavailable.'] },
      { method: 'POST', path: '/api/workspaces', summary: 'Create an empty workspace.', paramsLabel: 'Body', params: [{ name: 'name', type: 'string', required: true, description: 'Any text. FLUJO makes the folder name from it, adds a number when that is taken, and returns it as workspace.name; the text itself stays as workspace.title.' }], response: '201 { workspace, workspaces }' },
      { method: 'PATCH', path: '/api/workspaces', summary: 'Change the name people see for a workspace, or its configured filesystem roots.', notes: ['Every workspace can be renamed, also the default one. Its technical name (the folder) stays, and requests keep using it.', 'Names do not have to be different.'] },
      { method: 'DELETE', path: '/api/workspaces', summary: 'Delete a non-default workspace. It can be brought back for 30 days.', notes: ['Body contains name. What works in it stops, and goes on when it comes back.'] },
      { method: 'GET', path: '/api/workspaces/deleted', summary: 'List the deleted workspaces that can still be brought back.', response: 'TrashEntry[]' },
      { method: 'GET', path: '/api/workspaces/deleted/{name}', summary: 'One deleted workspace, by its technical name.', response: '{ name, keptUntil, trashId? } · 404' },
      { method: 'POST', path: '/api/workspaces/deleted/{name}', summary: 'Bring a deleted workspace back as it was.', response: '{ ok } · 404' },
      { method: 'DELETE', path: '/api/workspaces/deleted/{name}', summary: 'Remove a deleted workspace for good.', response: '{ ok } · 404' },
    ],
  },
  {
    id: 'trash',
    name: 'Recently deleted',
    description: 'What was deleted. It can be brought back for 30 days.',
    endpoints: [
      { method: 'GET', path: '/api/trash', summary: 'List what was deleted and can still be restored, newest first.', response: 'TrashEntry[] with id, kind, itemId, label, deletedAt and expiresAt.' },
      { method: 'DELETE', path: '/api/trash/{id}', summary: 'Delete one entry for good, with everything that was kept for it.', response: '{ deleted: true } or 404.' },
      { method: 'POST', path: '/api/trash/{id}/restore', summary: 'Bring one entry back.', response: '{ restored: true, item } or 404.' },
      { method: 'POST', path: '/api/deletions', summary: 'Move many agents, automations, apps and AI models to the trash in one step. It goes on to its end without you; send the same body again to wait for the rest.', response: '{ id, things, done, isDone, deleted: [{ trashId }], kept: [{ id, reason: { error, code? } }] }' },
      { method: 'GET', path: '/api/deletions', summary: 'What you delete or bring back right now.', response: 'An array of the same answers.' },
      { method: 'POST', path: '/api/deletions/{id}/undo', summary: 'End a deletion where it is and bring back everything it deleted. It goes on to its end without you; send the same request again to wait for the rest.', response: 'The deletion, with undo: { done, isDone, failed: [{ error, code? }] }. failed has the reasons why something could not come back.' },
      { method: 'GET', path: '/api/missing', summary: 'Which of these things are not here, how they were called last and what brings them back.', paramsLabel: 'Query', params: [{ name: 'kind', type: 'string', required: true, description: "'ai', 'agent', 'memory', 'app', 'automation' or 'machine'." }, { name: 'id', type: 'string', required: true, description: 'The id, or the name of an app. Repeat it for several.' }], response: '{ gone: [{ kind, id, name, trashId?, deletedAt?, keptUntil?, restingAutomations? }] }. Whatever is here is left out.' },
    ],
  },
  {
    id: 'tickets',
    name: 'Tickets',
    description: 'Workspace-scoped messages and follow-up tasks left by agents.',
    endpoints: [
      { method: 'GET', path: '/api/tickets', summary: 'List tickets with status, label, search, limit, and offset filters.', notes: ['presence=1 returns a count for the selected status. Requires local access and an unlocked workspace.'] },
      { method: 'POST', path: '/api/tickets', summary: 'Create a ticket using the current ticket input schema.', response: '201 ticket or 400 validation error.' },
      { method: 'DELETE', path: '/api/tickets', summary: 'Move tickets to the trash by ID.', notes: ['Body: { ids: string[] }. The answer has the undoId for POST /api/trash/{id}/restore.'] },
    ],
  },
  {
    id: 'persistent-agents',
    name: 'Agents with memory (personas and roles)',
    description: 'Agents that remember, and the abilities they are made from. These are guarded administration endpoints, not ordinary OpenAI-compatible model calls.',
    endpoints: [
      { method: 'GET', path: '/v1/personas', summary: 'List Personas in the selected workspace.' },
      { method: 'POST', path: '/v1/personas', summary: 'Create a Persona from a Role using the current Persona factory schema.', notes: ['Requires local access and an unlocked workspace. Invalid configuration returns 400; missing role version returns 404; conflicts return 409.'] },
      { method: 'GET', path: '/v1/roles', summary: 'List role definitions, versions, and public role projections.', notes: ['includeArchived=true includes archived definitions.'] },
      { method: 'POST', path: '/v1/roles', summary: 'Create a Role using the current role administration schema.', notes: ['Requires local access and an unlocked workspace. Consult the source-derived inventory for lifecycle and goal child routes.'] },
    ],
  },
  {
    id: 'openai',
    name: 'Chat — OpenAI-compatible',
    description:
      'A drop-in OpenAI-compatible surface. In OpenAI-compatible clients (Roo Code, Cline, Cursor, the OpenAI SDK, …) set the Base URL to this instance + "/v1" (e.g. http://localhost:4200/v1) and the model to a flow id (format flow-<NAME>, as listed by /v1/models).',
    endpoints: [
      {
        method: 'POST',
        alsoMethods: ['GET'],
        path: '/v1/chat/completions',
        summary:
          'OpenAI-compatible chat completion. Runs a FLUJO flow as the model. Supports streaming and non-streaming. A page of this computer may use it too, another website once it is allowed in Settings (POST /api/websites); rate-limited (~6000 req/min).',
        paramsLabel: 'Body',
        params: [
          { name: 'model', type: 'string', required: true, description: 'Flow to run, as flow-<NAME>.' },
          { name: 'messages', type: 'ChatMessage[]', required: true, description: 'Conversation messages (OpenAI shape).' },
          { name: 'stream', type: 'boolean', description: 'Stream the response as SSE chunks.' },
          { name: 'metadata', type: 'object', description: 'FLUJO\'s own settings, every value a string. conversationId: continue this conversation. appendMessages "true": messages holds only what is new, FLUJO adds it to the saved conversation. requireApproval "true": ask a person before every tool, "false": never ask; with approvalLevel "matters" and "true": ask only when it matters. It is saved for later runs. Left out, the saved choice stays, and a new conversation does not ask. A request can make a conversation ask more, never less. flujodebug "true": run in the visual debugger (single-step). flujo "true": the request comes from FLUJO itself.' },
        ],
        notes: [
          THINKING_NOTE,
          FORMAT_NOTE,
          'An Antigravity model without an API key runs on the Google sign-in of the computer running FLUJO, which Google does not allow other apps to use. A request without the flujo flag that reaches one, directly or through a flow, answers 403 antigravity_sign_in_not_for_outside_apps before the CLI starts. Give the model a Gemini API key to use it from another app.',
        ],
        noteKeys: ['docs.endpoint.thinking', 'docs.endpoint.format'],
        response: 'OpenAI ChatCompletion object, or an SSE stream of chunks when stream=true.',
      },
      {
        method: 'GET',
        path: '/v1/models',
        summary: 'List configured AI models, fallback policies and agents in the OpenAI model-list shape.',
        summaryKey: 'docs.endpoint.models.list.summary',
        response: 'A model list whose ids are model-<NAME>, policy/<NAME> and flow-<NAME>.',
        responseKey: 'docs.endpoint.models.list.response',
      },
      {
        method: 'GET',
        path: '/v1/models/{modelId}',
        summary: 'Get one AI model, fallback policy or agent from that list.',
        summaryKey: 'docs.endpoint.models.get.summary',
        response: 'The listed model object, or a short model_not_found error.',
        responseKey: 'docs.endpoint.models.get.response',
      },
      {
        method: 'POST',
        path: '/v1/responses',
        summary:
          'OpenAI Responses API, for clients such as Codex and ChatGPT Desktop (set wire_api = "responses"). Runs a flow (flow-<NAME>) or answers directly from a configured model (model-<NAME>, policy/<NAME>). Supports streaming with the full Responses event stream, function and custom tool calls, images and usage. A page of this computer may use it too, another website once it is allowed in Settings (POST /api/websites); rate-limited like chat completions.',
        paramsLabel: 'Body',
        params: [
          { name: 'model', type: 'string', required: true, description: 'flow-<NAME>, model-<NAME> or policy/<NAME>, as listed by /v1/models.' },
          { name: 'input', type: 'string | InputItem[]', required: true, description: 'Text, or messages, function_call, function_call_output, custom_tool_call and custom_tool_call_output items, and the call and output items of shell, local_shell, apply_patch and computer. Reasoning items are skipped.' },
          { name: 'instructions', type: 'string', description: 'System prompt placed first.' },
          { name: 'tools', type: 'Tool[]', description: 'function, custom and namespace tools, also when they arrive as additional_tools or tool_search_output input items. The model\'s calls come back as function_call / custom_tool_call items for the client to run. A flow runs its own tools and hands out only the calls of the tools the client offered. The tools OpenAI defines and the client runs (shell with a local environment, local_shell, apply_patch, computer, computer_use_preview) go to every model too, and their calls come back as shell_call, local_shell_call, apply_patch_call and computer_call items. Hosted tools such as web_search are left out: the response header x-flujo-ignored-tools names them, and a model asked directly (not through a flow) is told.' },
          { name: 'tool_choice', type: 'string | object', description: '"auto" lets the model decide and "none" offers no tools. When a call is demanded, FLUJO tells a model asked directly that it must call the tool; an agent decides by itself. allowed_tools offers only the tools it names. A tool FLUJO leaves out is refused by name.', descriptionKey: 'docs.endpoint.responses.toolChoice' },
          { name: 'previous_response_id', type: 'string', description: 'Continues a response that ended with function_call items: send only their function_call_output items in input. FLUJO keeps such a response until its calls are answered or cancelled; anything else is refused with 400 previous_response_not_found, so send the whole conversation in input.' },
          { name: 'stream', type: 'boolean', description: 'Stream response.* events as SSE.' },
          { name: 'temperature, max_output_tokens', type: 'number', description: 'Passed to every AI answer in the request. Reaching max_output_tokens ends the response as incomplete with reason max_output_tokens.', descriptionKey: 'docs.endpoint.responses.limits' },
        ],
        notes: [
          'Responses are not stored. Only a response that waits for the client\'s tool results is kept, for previous_response_id and POST /v1/responses/{id}/cancel.',
          'A direct model or policy answer streams as the provider writes when that provider supports streaming. Otherwise it arrives in one piece. An agent streams as its AI writes.',
          'Settings that change nothing in FLUJO do not stop a request: the response header x-flujo-ignored-settings names them. Only conversation, prompt and background are refused, with a sentence that says what to send instead.',
          THINKING_NOTE,
          FORMAT_NOTE,
        ],
        noteKeys: [
          'docs.endpoint.responses.storage',
          'docs.endpoint.responses.streaming',
          'docs.endpoint.responses.settings',
          'docs.endpoint.thinking',
          'docs.endpoint.format',
        ],
        response: 'A Response object, or an SSE stream of response events ending in response.completed or response.incomplete when stream=true.',
        responseKey: 'docs.endpoint.responses.response',
      },
      {
        method: 'POST',
        path: '/v1/responses/{responseId}/cancel',
        requestBody: 'none',
        summary: 'Gives up on a response that waits for the client\'s tool results: the run waiting for them stops. Only the caller that started the response may cancel it.',
        response: '{ id, object: "response", status: "cancelled", output: [] }, or 404 response_not_found when FLUJO keeps no such response.',
      },
      {
        method: 'POST',
        path: '/v1/messages',
        summary:
          'Anthropic Messages API, for clients such as Claude Code and the Anthropic SDKs (set ANTHROPIC_BASE_URL to this instance, without /v1). Runs a flow (flow-<NAME>) or answers directly from a configured model of any provider (model-<NAME>, policy/<NAME>). Supports streaming with the Messages event stream, tool_use and tool_result blocks, images, PDF documents and usage. A page of this computer may use it too, another website once it is allowed in Settings (POST /api/websites); rate-limited like chat completions.',
        paramsLabel: 'Body',
        params: [
          { name: 'model', type: 'string', required: true, description: 'flow-<NAME>, model-<NAME> or policy/<NAME>, as listed by /v1/models.' },
          { name: 'messages', type: 'Message[]', required: true, description: 'user, assistant and system messages with text, image, document, tool_use, tool_result and tool_reference blocks. Thinking blocks are skipped. Blocks of a kind FLUJO does not know are left out: the response header x-flujo-ignored-blocks names them.' },
          { name: 'system', type: 'string | TextBlock[]', description: 'System prompt placed first.' },
          { name: 'tools', type: 'Tool[]', description: 'Client tools with an input_schema. The tools Anthropic defines and the client runs (bash, text_editor, memory, computer, computer_toolset, browser_toolset) go to every model too. The model\'s calls come back as tool_use blocks for the client to run, with toolset_name for a toolset. A flow runs its own tools and hands out only the calls of the tools the client offered. Tools Anthropic runs itself, such as web_search, are left out: the response header x-flujo-ignored-tools names them, and a model asked directly (not through a flow) is told.' },
          { name: 'tool_choice', type: 'object', description: '{ type: "auto" } lets the model decide and { type: "none" } offers no tools. With "any" or "tool", FLUJO tells a model asked directly that it must call the tool; an agent decides by itself. A tool FLUJO leaves out is refused by name.', descriptionKey: 'docs.endpoint.messages.toolChoice' },
          { name: 'stream', type: 'boolean', description: 'Stream message_start, content_block_*, message_delta and message_stop events as SSE.' },
          { name: 'max_tokens, temperature', type: 'number', description: 'Passed to every AI answer in the request. Reaching max_tokens ends the message with stop_reason max_tokens.', descriptionKey: 'docs.endpoint.messages.limits' },
        ],
        notes: [
          'POST /v1/messages/count_tokens takes the same body and answers { input_tokens } with an estimate.',
          'The answer ends at the first of the stop_sequences. Settings that change nothing in FLUJO, such as top_p, do not stop a request: the response header x-flujo-ignored-settings names them. Errors use the Anthropic shape { type: "error", error: { type, message } }.',
          THINKING_NOTE,
          FORMAT_NOTE,
        ],
        noteKeys: ['docs.endpoint.messages.countTokens', 'docs.endpoint.messages.settings', 'docs.endpoint.thinking', 'docs.endpoint.format'],
        response: 'A Message object, or an SSE stream of message_start, content_block_start, content_block_delta, content_block_stop, message_delta and message_stop events when stream=true.',
      },
      {
        method: 'GET',
        alsoMethods: ['POST', 'DELETE'],
        path: '/api/websites',
        summary: 'Which other websites may use the endpoints above, and which ones asked last. POST allows one, DELETE takes it back. The same list is in Settings under "Websites that may use FLUJO".',
        response: '{ allowed: string[], turnedAway: [{ website, at }], needsKey }',
      },
    ],
  },
  {
    id: 'conversations',
    name: 'Conversations & Execution',
    description:
      'Manage conversations and drive flow execution: live event streaming (SSE), tool-call approval, cancellation, and visual-debugger stepping.',
    endpoints: [
      {
        method: 'GET',
        path: '/v1/chat/conversations',
        summary: 'List all conversations (id, title, flowId, createdAt, updatedAt, status), newest first.',
        response: 'Conversation summary array.',
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations',
        summary: 'Create a new conversation and initialize its execution state.',
        paramsLabel: 'Body',
        params: [
          { name: 'id', type: 'string', required: true, description: 'Client-generated conversation id.' },
          { name: 'title', type: 'string', required: true, description: 'Display title.' },
          { name: 'flowId', type: 'string', required: true, description: 'Agent of this conversation. The id `quickchat-<conversation id>` without `flowSnapshot` copies the model, instructions, apps and settings of that chat with an AI.' },
          { name: 'flowSnapshot', type: 'Flow', description: 'What POST /api/flow/quick-chat returned, for a chat with an AI without a saved agent.' },
          { name: 'createdAt', type: 'number', description: 'Unix ms timestamp; now when left out.' },
          { name: 'updatedAt', type: 'number', description: 'Unix ms timestamp; now when left out.' },
        ],
      },
      {
        method: 'POST',
        path: '/api/flow/quick-chat',
        summary: 'Prepare a chat with one AI and the apps it may use, without a saved agent. It neither saves nor runs anything: create the conversation with the returned flow, choose its folder, then send messages.',
        paramsLabel: 'Body',
        params: [
          { name: 'modelId', type: 'string', required: true, description: 'Id of a saved AI, as listed by GET /api/model.' },
          { name: 'servers', type: 'object[]', description: 'Apps the AI may use: { name, enabledTools? }. Without enabledTools every tool of the app. The built-in ones are filesystem, bash and browser. The tools that find other agents and apps are always added.' },
          { name: 'systemPrompt', type: 'string', description: 'Instructions for the AI. The folder does not belong here: every message tells it.' },
          { name: 'conversationId', type: 'string', description: 'Id of the conversation to create; a new one when left out.' },
        ],
        response: '{ conversationId, flow } · 400 unknown model or app · 403 chats with an AI without an agent are off in this workspace · 503 an app does not answer',
        details: CHAT_IN_FOLDER_EXAMPLE,
      },
      {
        method: 'GET',
        path: '/api/projects',
        summary: 'List the project folders of the workspace with their git branches and worktrees, the one new chats start in, and the folder one conversation works in.',
        paramsLabel: 'Query',
        params: [{ name: 'conversationId', type: 'string', description: 'Also answer with the folder of this conversation.' }],
        response: '{ projects: [{ path, name, git }], activeProject, chat: { project, path, missing, agentsCanWork, git } | null }',
        notes: ['With people signing in, git is null for whoever may not use the computer FLUJO runs on.'],
      },
      {
        method: 'POST',
        path: '/api/projects',
        summary: 'Choose the folder a conversation works in, or change the project folders of the workspace.',
        paramsLabel: 'Body',
        params: [
          { name: 'action', type: "'bindChat' | 'add' | 'activate' | 'remove' | 'switchBranch' | 'createBranch' | 'addWorktree' | 'removeWorktree'", required: true, description: 'bindChat: let conversationId work in path. add: make path a project, and the one new chats start in. activate or remove: project. The others work on the git checkout in path.' },
          { name: 'conversationId', type: 'string', description: 'Required for bindChat. addWorktree: let this conversation work in the new worktree.' },
          { name: 'path', type: 'string', description: 'Absolute folder path. For everything but add it must be a project or a git worktree of one.' },
          { name: 'project', type: 'string', description: 'Project folder for activate and remove, and for bindChat without path.' },
          { name: 'branch', type: 'string', description: 'For switchBranch, createBranch and addWorktree.' },
          { name: 'createBranch', type: 'boolean', description: 'addWorktree: create the branch.' },
          { name: 'worktree', type: 'string', description: 'removeWorktree: the worktree folder.' },
        ],
        response: 'The answer of GET /api/projects after the change · 400 { error, code } the folder is no project or folder access keeps agents out · 409 git refused',
        notes: ['Only for programs on the computer running FLUJO. The AI hears the folder with the next message; removing a project never deletes its folder.'],
      },
      {
        method: 'GET',
        alsoMethods: ['PATCH', 'DELETE'],
        path: '/v1/chat/conversations/{conversationId}',
        summary:
          'GET the displayed conversation (messages + metadata); PATCH renames it or changes who answers (the setup route changes every part); DELETE removes the conversation and its event log.',
        paramsLabel: 'Body',
        params: [
          { name: 'flowId', type: 'string', description: 'The saved agent that answers from the next message on (PATCH only).' },
          { name: 'quickChatModelId', type: 'string', description: 'The model that answers from the next message on (PATCH only). Settings the new model does not have are dropped.' },
          { name: 'modelOverrides', type: 'object', description: 'Settings for this chat only, when a model answers in it (PATCH only): `reasoningEffort`, `thinkingLevel`, `serviceTier`, `temperature`, `maxTokens`. Replaces the earlier ones; null goes back to the saved model settings.' },
        ],
        response:
          'Conversation with messages, plus usage (accumulated input/output totals, including cached input, and per-node breakdown), status, and contextInfo (latest individual model request and context limit, when available). contextWindowSource distinguishes runtime-reported limits from model settings. Context counts are omitted when unknown; accumulated agent usage is never a context measurement.',
        notes: [
          'Messages are a projection of the append-only conversation log when one exists (legacy conversations without a log are served as stored). Node system prompts are never included.',
          'Subflow steps appear inline as depth-tagged, display-only messages (nested in the chat UI); they are never part of the parent\'s model context.',
          '`setup` says who and what answers next: answerer, instructions, apps, folder, level and options; `newerVersion` when the saved agent changed since, `missing` when the one who should answer is gone. The first message of every answer carries `answeredBy`: who and what made it, written once when the answer started.',
        ],
      },
      {
        method: 'GET',
        path: '/v1/chat/conversations/{conversationId}/flow',
        summary:
          'The agent a conversation works with: its own copy when it has one (chats with an AI, helpers, runs started through the API), otherwise the saved agent. A finished conversation gets the saved agent as its last run used it.',
        response: 'Flow · 404 unknown conversation or deleted agent',
      },
      {
        method: 'GET',
        path: '/v1/chat/conversations/{conversationId}/messages',
        summary: 'One page of a conversation of any length: the newest messages, or the ones before, after or around a message.',
        paramsLabel: 'Query',
        params: [
          { name: 'before', type: 'string', description: 'Message id: the messages before it.' },
          { name: 'after', type: 'string', description: 'Message id: the messages after it. Use only one of before, after and around.' },
          { name: 'around', type: 'string', description: 'Message id: a page with that message in it.' },
          { name: 'from', type: 'number', description: 'The place of the first message, counted from 0: from=0 is the beginning.' },
          { name: 'limit', type: 'number', description: 'How many messages (200 when omitted).' },
        ],
        response: '{ messages, before?, after?, seq, totalCount, startIndex, endIndex, hasMoreBefore, hasMoreAfter, openMessage? } · 400 · 404 unknown conversation. before and after are set when there are more messages on that side. For a message that is gone you get the newest page. openMessage is the text a model is writing right now.',
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/messages',
        summary: 'Send a message. The answer comes as soon as the message is safe; the agent works on it afterwards. Make the same request again as often as you need: the message arrives once.',
        paramsLabel: 'Body',
        params: [
          { name: 'clientId', type: 'string', required: true, description: 'The id of the message, made by you (letters, digits, - and _).' },
          { name: 'text', type: 'string', required: true, description: 'What you say.' },
          { name: 'when', type: "'now' | 'after'", required: true, description: "'now' reaches an agent that is at work; 'after' waits until its work is done." },
          { name: 'files', type: 'FileReference[]', description: 'Files that were brought with PUT /api/chat/attachments/{id}.' },
          { name: 'setup', type: 'ChatSetup', description: 'Who answers, and how. Makes the conversation when there is none with this id.' },
        ],
        response: '202 { at, entry } · 400 · 404 no such conversation and no setup · 410 deleted · 507 disk full',
      },
      {
        method: 'PATCH',
        path: '/v1/chat/conversations/{conversationId}/messages/{clientId}',
        summary: 'Change a message that waits, or send one that failed again.',
        paramsLabel: 'Body',
        params: [
          { name: 'text', type: 'string', description: 'The new text.' },
          { name: 'when', type: "'now' | 'after'", description: "'now' sends it at once." },
        ],
        response: '{ at } · 404 · 409 the agent has it already · 410',
      },
      {
        method: 'DELETE',
        path: '/v1/chat/conversations/{conversationId}/messages/{clientId}',
        summary: 'Take a waiting message back.',
        response: '{ at } · 404 · 409 the agent has it already · 410',
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/stop',
        summary: 'End the work you saw. Work that began later goes on, and waiting messages stay.',
        paramsLabel: 'Body',
        params: [
          { name: 'run', type: 'string', description: 'The id of the work, from /open.' },
          { name: 'messages', type: 'string[]', description: 'Or the messages whose work should end.' },
        ],
        response: '{ at } · 404 · 410',
      },
      {
        method: 'GET',
        path: '/v1/chat/conversations/{conversationId}/open',
        summary: 'A conversation as it is at one moment: a page of messages, the text being written, the work under way, waiting messages, open questions and how it is set up.',
        paramsLabel: 'Query',
        params: [
          { name: 'around', type: 'string', description: 'Message id: the page with that message (the newest page when omitted).' },
          { name: 'limit', type: 'number', description: 'How many messages (60 when omitted).' },
        ],
        response: 'ChatSnapshot · 404 · 410. Follow it from the numbers in `at` with /v1/chat/stream.',
      },
      {
        method: 'PATCH',
        path: '/v1/chat/conversations/{conversationId}/setup',
        summary: 'Change who and what answers in a conversation. Counts from the next answer; one that is being written keeps what it started with.',
        paramsLabel: 'Body',
        params: [
          { name: 'answerer', type: '{ kind, id, version? }', description: "Who answers: kind 'ai', 'agent', 'memory' (an agent with memory) or 'choice' (a choice list of AIs). Without version an agent answers in its newest one." },
          { name: 'instructions', type: 'string | null', description: 'For an agent they come on top of its own.' },
          { name: 'apps', type: 'Array<{ server, tools? }>', description: 'Connected apps; every tool of an app when tools is left out. An agent with memory has only the apps of its own.' },
          { name: 'folder', type: '{ path } | null', description: 'A project folder of this workspace or one of its worktrees.' },
          { name: 'level', type: "'ask' | 'matters' | 'never'", description: 'When a person is asked before a tool runs.' },
          { name: 'options', type: 'object | null', description: '`effort`, `speed`, `temperature` and `maxTokens` of an AI, or `startAt`: the step of an agent.' },
        ],
        response: '{ at, setup } · 400 · 403 · 404 unknown conversation, or somebody or something chosen is not there · 409 apps for an agent with memory · 503 an added app does not answer',
        notes: [
          'Send only the parts that change; null takes one away. A body with answerer, apps and level is a whole setup: what it leaves out is taken away.',
        ],
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/save-as-agent',
        summary: 'Make a saved agent of the setup of a conversation, with its instructions, apps, first step and options. The conversation goes on as it is.',
        paramsLabel: 'Body',
        params: [
          { name: 'name', type: 'string', required: true, description: 'Name of the agent; a number is added when the name is taken.' },
          { name: 'creationId', type: 'string', required: false, description: 'A UUID made by you. The same one makes no second agent, so a request without an answer can be sent again.' },
        ],
        response: '201 { agent: { id, name } } · 400 · 404 · 409 an agent with memory answers, or nobody',
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/truncate',
        summary: 'Take a message and everything after it out of a conversation. Waits until a run in it has ended.',
        paramsLabel: 'Body',
        params: [{ name: 'messageId', type: 'string', required: true, description: 'First message to take out.' }],
        response: '{ messageCount } · 400 · 404 · 409 Persona conversation',
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/fork',
        summary: 'Copy a conversation up to a message, or from it on, into a new one. Does not wait for a run in it.',
        paramsLabel: 'Body',
        params: [
          { name: 'messageId', type: 'string', required: true, description: 'The last message of the head, or the first of the tail.' },
          { name: 'half', type: "'head' | 'tail'", description: "Which side to copy ('head' when omitted)." },
          { name: 'title', type: 'string', description: 'Title of the copy (when omitted, the title with the next free number, like "Trip 2").' },
          { name: 'corrects', type: 'boolean', description: 'Make another version of the same chat instead: everything before the message, for a corrected message in its place. For a run of an automation or a helper it is a chat of its own.' },
        ],
        response: '201 { conversationId } · 400 · 404 · 409 Persona conversation',
      },
      {
        method: 'GET',
        path: '/v1/chat/conversations/{conversationId}/events',
        summary:
          'Server-Sent Events stream of execution events (node:enter/exit, message, usage, run:*). Supports Last-Event-ID reconnect.',
        paramsLabel: 'Query',
        params: [{ name: 'fromSeq', type: 'number', description: 'Replay events from this sequence number.' }],
        response: 'text/event-stream of ExecutionEvent objects with monotonic seq ids.',
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/respond',
        summary: 'Approve or reject a pending tool call; resumes execution when all pending calls are handled.',
        paramsLabel: 'Body',
        params: [
          { name: 'action', type: '"approve" | "reject"', required: true, description: 'Decision for the tool call.' },
          { name: 'toolCallId', type: 'string', required: true, description: 'Which pending tool call.' },
        ],
      },
      {
        method: 'GET',
        path: '/api/needs-you',
        summary: 'List every open question, form, approval and Human step across chats, helpers, Personas, meetings and automations, also of the linked machines.',
      },
      {
        method: 'POST',
        path: '/api/needs-you/{id}',
        summary: 'Answer one of them. The first answer counts; answering again gives it back.',
      },
      {
        method: 'GET',
        path: '/api/human-tasks',
        summary: 'List Human steps that wait for a person: ids, flow, step title, mode and times, never the content.',
      },
      {
        method: 'GET',
        path: '/api/human-tasks/{requestId}',
        summary: 'Show one Human step: the question, what to check, the questions to fill in, its digest and its deadline, if it has one.',
      },
      {
        method: 'POST',
        path: '/api/human-tasks/{requestId}',
        summary: 'Answer a Human step, also one a sub-flow or a Persona asked. The answer is checked and saved first; the run then goes on in the background.',
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/cancel',
        summary: 'Request cancellation of an in-progress run (sets the isCancelled flag).',
      },
      {
        method: 'PUT',
        path: '/v1/chat/conversations/{conversationId}/breakpoints',
        summary: 'Set the visual-debugger breakpoint node ids.',
        paramsLabel: 'Body',
        params: [{ name: 'breakpoints', type: 'string[]', required: true, description: 'Node ids to break on.' }],
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/debug/step',
        summary: 'Execute exactly one productive step (only when status is paused_debug); pauses after advancing.',
      },
      {
        method: 'POST',
        path: '/v1/chat/conversations/{conversationId}/debug/continue',
        summary: 'Resume a debug session — run freely to the next pause, tool approval, or completion.',
      },
      {
        method: 'PATCH',
        path: '/v1/chat/conversations/{conversationId}/edit-state',
        summary: 'Edit paused debug state (a message\'s content, or the next node to run). Only when paused_debug.',
        paramsLabel: 'Body',
        params: [
          { name: 'messageId', type: 'string', description: 'Message to edit.' },
          { name: 'content', type: 'string', description: 'New message content.' },
          { name: 'currentNodeId', type: 'string', description: 'Override the next node.' },
        ],
      },
    ],
  },
  {
    id: 'model',
    name: 'Models',
    description: 'CRUD for model configurations and provider model discovery. API keys are encrypted at rest and never returned to the browser in clear text.',
    endpoints: [
      {
        method: 'GET',
        alsoMethods: ['POST'],
        path: '/api/model',
        summary: 'GET lists all models; POST creates a model (201 on success; names may repeat).',
        paramsLabel: 'Body',
        params: [{ name: 'model', type: 'Model', required: true, description: 'Model config (POST). Secrets are stored encrypted.' }],
        notes: ['Stored API keys are masked before reaching the frontend — never expect a clear-text key in a response.', KEY_STAYS_HOME],
      },
      {
        method: 'GET',
        alsoMethods: ['PUT', 'DELETE'],
        path: '/api/model/{id}',
        summary: 'GET / PUT / DELETE a single model. The path id is authoritative on PUT. DELETE returns 204.',
        notes: [KEY_STAYS_HOME],
      },
      {
        method: 'POST',
        path: '/api/model/provider',
        summary: 'Fetch available models from a provider, using a supplied or stored API key (resolved server-side).',
        paramsLabel: 'Body',
        params: [
          { name: 'baseUrl', type: 'string', required: true, description: 'Provider base URL.' },
          { name: 'modelId', type: 'string', description: 'Existing model whose stored key to reuse.' },
          { name: 'searchTerm', type: 'string', description: 'Filter the returned model list.' },
        ],
        notes: ['Accepts an apiKey only inbound to query the provider; keys are never echoed back to the client.'],
      },
    ],
  },
  {
    id: 'flow',
    name: 'Flows',
    description:
      'CRUD for flow definitions, programmatic flow authoring (FlowSpec), LLM flow generation, and prompt rendering for individual nodes. For creating flows programmatically, prefer POST /api/flow/compile with a FlowSpec — the raw Flow format (ReactFlow JSON) is the internal canvas representation and easy to get subtly wrong.',
    endpoints: [
      {
        method: 'POST',
        path: '/api/flow/compile',
        summary:
          'Compile a FlowSpec (the semantic authoring format — see below) into a complete flow, validate it, and optionally save it. Deterministic, no LLM: layout, ids, handles, and MCP wiring are generated for you. THE recommended way for external apps and agents to create flows. Also exposed as MCP tools (create_flow / validate_flow_spec) on /mcp-flows.',
        paramsLabel: 'Body',
        params: [
          { name: 'spec', type: 'FlowSpec', required: true, description: 'The flow specification (format below).' },
          { name: 'save', type: 'boolean', description: 'Persist the flow — only happens when validation finds ZERO errors.' },
        ],
        response: '{ flow, validation: { issues, errorCount, warningCount, isRunnable }, saved } — 201 when saved, 200 otherwise. Iterate on the issues until clean.',
        details: FLOWSPEC_DOC,
      },
      {
        method: 'POST',
        path: '/api/flow/generate',
        summary:
          'Generate a draft flow from a natural-language description using one of your configured models. The model authors a FlowSpec, FLUJO compiles + validates it and feeds problems back for a bounded number of repair rounds. The generator can always SEARCH the public MCP registry; with allowInstall it can also INSTALL servers it needs. Returns an UNSAVED draft (the UI opens it in the builder for review); persist via the normal save path or /api/flow/compile.',
        paramsLabel: 'Body',
        params: [
          { name: 'description', type: 'string', required: true, description: 'What the flow should do, in plain language.' },
          { name: 'modelId', type: 'string', required: true, description: 'Configured model that does the generating.' },
          { name: 'maxRepairs', type: 'number', description: 'Repair rounds after the first attempt (default 1, max 2).' },
          { name: 'allowInstall', type: 'boolean', description: 'Let the generator install MCP servers from the public registry (downloads + RUNS third-party packages on this machine). Off by default.' },
        ],
        response: '{ flow, validation, attempts, installedServers } — the flow is a draft; nothing flow-related is persisted by this endpoint (installed servers ARE persisted).',
        notes: ['allowInstall executes third-party code with this machine\'s user permissions — opt in deliberately.'],
      },
      {
        method: 'GET',
        alsoMethods: ['POST'],
        path: '/api/flow',
        summary: 'GET lists all flow definitions; POST creates a flow (create-only; 409 if the id exists). POST takes the raw internal Flow format — prefer /api/flow/compile for programmatic creation.',
        paramsLabel: 'Body',
        params: [{ name: 'flow', type: 'Flow', required: true, description: 'Flow object including id (POST).' }],
      },
      {
        method: 'GET',
        alsoMethods: ['PUT', 'DELETE'],
        path: '/api/flow/{id}',
        summary: 'GET / PUT / DELETE a single flow. On PUT the path id wins over the body id (404 if missing).',
      },
      {
        method: 'POST',
        path: '/api/flow/prompt-renderer',
        summary: 'Render the assembled prompt for a node within a flow.',
        paramsLabel: 'Body',
        params: [
          { name: 'flowId', type: 'string', required: true, description: 'Flow containing the node.' },
          { name: 'nodeId', type: 'string', required: true, description: 'Node to render.' },
          { name: 'options', type: 'object', description: 'Render options.' },
        ],
      },
    ],
  },
  {
    id: 'planned-executions',
    name: 'Automations',
    description:
      'Run agents headlessly on triggers: schedules (cron), inbound webhooks, and more. Managed from Automations; each run is recorded in a per-automation run history. The compatibility API remains /api/planned-executions.',
    endpoints: [
      {
        method: 'GET',
        alsoMethods: ['POST', 'PATCH'],
        path: '/api/planned-executions',
        summary:
          'GET lists all planned executions with live trigger status and last run; POST creates one; PATCH toggles the global pause switch ({ paused: boolean }).',
        response: 'GET: { paused, executions: [{ execution, status, lastRun, needsStarter?, missing? }] }. needsStarter: a team’s automation nobody is recorded for; saving it takes it over. missing (agent or app): it names one that was deleted.',
      },
      {
        method: 'GET',
        alsoMethods: ['PATCH', 'DELETE'],
        path: '/api/planned-executions/{id}',
        summary:
          'GET / PATCH / DELETE a single planned execution. PATCH takes a partial config and re-arms the trigger. DELETE moves it to the trash and answers { success, undoId }.',
      },
      {
        method: 'POST',
        path: '/api/planned-executions/{id}/run',
        summary: 'Run now, even while the execution is disabled or paused, and wait for the run. A start that has to wait in line answers 202 at once and runs by itself later.',
        response: '{ record: RunRecord } with status, output preview, and token usage, or 202 { queued, runId, queuedAt }.',
      },
      {
        method: 'GET',
        path: '/api/planned-executions/{id}/runs',
        summary: 'The execution’s run history: the newest runs, oldest first. "older" in the answer is the "before" of the request for the runs before them.',
      },
      {
        method: 'DELETE',
        path: '/api/planned-executions/{id}/starts',
        summary: 'Take the starts that wait in line out of it. POST /api/trash/{undoId}/restore puts them back in their places.',
        response: '{ cleared: number, undoId?: string } · 404',
      },
      {
        method: 'POST',
        path: '/api/planned-executions/preview-schedule',
        summary: 'Validate a cron pattern and preview its next fire times (editor helper).',
        paramsLabel: 'Body',
        params: [
          { name: 'cron', type: 'string', required: true, description: 'Cron pattern (5 or 6 fields).' },
          { name: 'timezone', type: 'string', description: 'IANA timezone name.' },
        ],
        response: '{ valid, error?, nextRuns: string[] }.',
      },
      {
        method: 'POST',
        path: '/api/webhooks/{id}',
        summary:
          'Inbound webhook trigger. Fires the planned execution with the request body as trigger context and responds 202 { runId } immediately (the flow runs in the background). For a synchronous answer use /v1/chat/completions instead.',
        paramsLabel: 'Query',
        params: [
          {
            name: 'token',
            type: 'string',
            required: true,
            description: 'Per-execution secret (alternatively send the X-Flujo-Token header).',
          },
        ],
        notes: [
          'Localhost-only by default; external callers must be explicitly allowed per execution.',
          'The webhook body is untrusted input to the flow — prompts should treat it as data.',
        ],
      },
      {
        method: 'POST',
        path: '/api/webhooks/mcp/{id}',
        summary:
          'Signed event from an MCP server, for an automation with the MCP event trigger. FLUJO hands this URL to the server itself.',
        paramsLabel: 'Query',
        params: [
          { name: 'v', type: 'string', required: true, description: 'Fingerprint of the subscription this delivery belongs to.' },
        ],
        notes: [
          'This computer only. Authenticated with Standard Webhooks signature headers.',
          'Answers 503 with Retry-After while it cannot start a run, and 410 to refuse a delivery for an automation that is gone or changed.',
          'Answers a verification message with { challenge } and takes gap and terminated notices (current MCP events extension draft).',
        ],
      },
    ],
  },
  {
    id: 'mcp',
    name: 'MCP Servers',
    description: 'Manage MCP server configurations, connection state, tool discovery, and tool invocation.',
    endpoints: [
      {
        method: 'GET',
        alsoMethods: ['POST'],
        path: '/api/mcp/servers',
        summary: 'GET lists all MCP server configs; POST registers a new one (a name in use gets -2 at the end).',
        paramsLabel: 'Body',
        params: [{ name: 'config', type: 'MCPServerConfig', required: true, description: 'Server config (POST).' }],
      },
      {
        method: 'GET',
        alsoMethods: ['PUT', 'DELETE'],
        path: '/api/mcp/servers/{name}',
        summary:
          'GET / PUT / DELETE an app config. PUT merges fields; toggling disabled connects or disconnects; a new name triggers a validated rename. DELETE without a plan moves the app to trash at once, where it can be restored. When a request includes a plan that no longer covers every agent, agent with memory, or automation that uses the app, DELETE answers 409 MCP_SERVER_IN_USE with the current uses. Send a current { plan: { choices: { [place key]: { replaceWith } | { remove: true } } } } to switch or release those places as one controlled change.',
      },
      {
        method: 'GET',
        path: '/api/mcp/servers/{name}/status',
        summary: 'Live connection status. Always 200, even when the server is down.',
        response: '{ status, ... }',
      },
      {
        method: 'POST',
        path: '/api/mcp/installations',
        summary: 'Add an app from GitHub. FLUJO downloads, installs, builds and starts it by itself, also after a restart.',
        paramsLabel: 'Body',
        params: [{ name: 'repositoryUrl', type: 'string', required: true, description: 'https://github.com/owner/repository, also with /tree/branch/folder.' }],
        response: '202 { name }. GET /api/mcp/status has the progress under installation.',
      },
      {
        method: 'POST',
        alsoMethods: ['GET', 'DELETE'],
        path: '/api/mcp/servers/{name}/installation',
        summary: 'POST updates an app or installs it again and answers at once with 202. DELETE stops that, or puts its message away. GET ?from=<byte> gives what the programs wrote.',
        paramsLabel: 'Body',
        params: [{ name: 'kind', type: "'update' | 'install'", required: true, description: 'Get the newest version, or install and build the files that are there (POST).' }],
        response: 'GET: { text, next }.',
      },
      {
        method: 'GET',
        path: '/api/mcp/servers/{name}/events',
        summary: 'List the events a server can report, for the automation editor.',
        response: '{ supported, events, error? }.',
      },
      {
        method: 'GET',
        path: '/api/mcp/servers/{name}/tools',
        summary: 'List tools exposed by a connected server.',
        response: '{ tools, error? } (empty tools + error when disconnected).',
      },
      {
        method: 'POST',
        path: '/api/mcp/servers/{name}/tools/{toolName}',
        summary: 'Invoke a tool on a server. Status may reflect the tool itself (408 on timeout).',
        paramsLabel: 'Body',
        params: [
          { name: 'args', type: 'Record<string, unknown>', required: true, description: 'Tool arguments.' },
          { name: 'timeout', type: 'number', description: 'Optional timeout (ms).' },
        ],
      },
      {
        method: 'GET',
        path: '/api/mcp/security-review/scanner',
        summary: 'Whether this machine can check the source of an app. POST prepares the checking program with Docker; GET then reports the progress.',
        response: '{ state: ready | not-prepared | preparing | no-docker | docker-stopped | no-buildx | administrator-image-missing, done?, steps?, failure? }',
      },
      {
        method: 'POST',
        path: '/api/mcp/security-review',
        summary: 'Optional on-demand SkillSpector static review of an immutable public GitHub source snapshot. Never installs or launches the candidate, calls a model, or grants consent.',
        paramsLabel: 'Body',
        params: [
          { name: 'repositoryUrl', type: 'string', required: true, description: 'Public https://github.com/owner/repository URL.' },
          { name: 'revision', type: 'string', description: 'Optional complete 40-character commit SHA; otherwise resolves HEAD once.' },
        ],
        response: '{ success: true, review: { status, source?, scanner?, risk?, findings?, limitations } }. Unsupported, unavailable, cancelled and partial reviews are explicit evidence states.',
        notes: [
          'Use Review source in Marketplace server details or the GitHub tab. Review is optional; existing trust and runtime consent remain separate.',
          'The checking program needs Docker with Linux containers. Prepare the check in the app builds it once from the pinned docker/skillspector.Dockerfile; FLUJO_SKILLSPECTOR_IMAGE (a full local sha256 image ID) wins for administrators. Review never pulls an image or installs its engine. See docs/guides/mcp-security-review.md.',
          'At most 256 files, 1 MiB per file and 8 MiB total; unsupported links, submodules, LFS pointers and truncated trees are refused. Private repositories and non-GitHub sources are unsupported. Public GitHub API rate limits apply.',
          'Static analysis has no network or model credentials. Offline dependency lookup and absent skill manifests limit coverage. A repository report does not certify Registry package bytes, downloaded dependencies, runtime tools or future revisions.',
        ],
      },
      {
        method: 'POST',
        path: '/api/mcp/model-risk-assessment',
        summary: 'Explicit advisory risk assessment of public GitHub evidence using a selected saved text model. No installation, model tools or execution consent.',
        paramsLabel: 'Body',
        params: [
          { name: 'repositoryUrl', type: 'string', required: true, description: 'Public https://github.com/owner/repository URL; captures HEAD once.' },
          { name: 'modelId', type: 'string', required: true, description: 'Saved request-response text connection ID in this workspace.' },
          { name: 'includeSource', type: 'boolean', required: true, description: 'Explicit opt-in to send bounded README/entry excerpts; false sends public signals only.' },
        ],
        response: '{ success: true, review: { status, reason?, model?, source?, assessment?: { score, rationale, flags } } }. A score is advisory and never grants trust.',
        notes: [
          'The action runs only after model selection and an explicit assessment click. Public evidence goes to that provider; fees and privacy terms apply. See docs/guides/mcp-model-risk-assessment.md.',
          'GitHub issue ratios exclude pull requests; missing signals remain unknown. Optional samples cover at most six files and 48 KiB, with pinned Git blob verification and visible truncation.',
          'Restricted adapter mode permits one physical tool-free request, no retries or redirects. CLI agents, fallback policies and non-text or mixed media models are unsupported.',
          'Source/model deadlines are 30/45 seconds with a 90-second overall deadline and 2,048 output tokens. One global slot remains occupied until cancelled work settles. Reports are not persisted.',
        ],
      },
      {
        method: 'POST',
        path: '/api/mcp/test-connection',
        summary: 'Run a real MCP handshake against an unsaved config (tests custom CAs and headers) without registering it.',
        paramsLabel: 'Body',
        params: [{ name: 'config', type: 'MCPServerConfig', required: true, description: 'Config to test.' }],
      },
      {
        method: 'POST',
        path: '/api/mcp/cancel',
        summary: 'Cancel an in-progress tool execution; force-reconnects if no token is supplied.',
        paramsLabel: 'Body',
        params: [{ name: 'reason', type: 'string', required: true, description: 'Cancellation reason.' }],
      },
    ],
  },
  {
    id: 'mcp-proxy',
    name: 'FLUJO as an MCP server (proxy)',
    description:
      'Re-expose a configured MCP server to EXTERNAL MCP clients (Claude Desktop, Cursor, Cline, mcp-inspector, …) so you configure the server once in FLUJO and reach it everywhere. Enable per server via the "Expose to external apps" toggle on its card. In your MCP client, add a Streamable-HTTP server with the URL below. One downstream server per endpoint, so tool names are unchanged. Localhost-only for now (no auth token in this version — see the security roadmap).',
    endpoints: [
      {
        method: 'POST',
        alsoMethods: ['GET', 'DELETE'],
        path: '/mcp-proxy/{server}',
        summary:
          'A Streamable-HTTP MCP endpoint that forwards tools/list and tools/call to the named downstream MCP server. {server} is the configured server name; it must have "Expose to external apps" enabled (otherwise 404). Rejects non-localhost requests.',
        response: 'MCP JSON-RPC over Streamable HTTP (handled by your MCP client, not called directly).',
      },
    ],
  },
  {
    id: 'mcp-flows',
    name: 'FLUJO as an MCP server (flows + authoring)',
    description:
      'A Streamable-HTTP MCP endpoint that exposes FLUJO itself to external MCP clients. Every saved flow is a callable tool (running it ephemerally and returning its output), and three authoring tools let an external agent CREATE flows by sending a semantic FlowSpec — no raw ReactFlow JSON required. Localhost-only (same posture as the proxy).',
    endpoints: [
      {
        method: 'POST',
        alsoMethods: ['GET', 'DELETE'],
        path: '/mcp-flows',
        summary:
          'MCP server with flow tools plus authoring and connector acquisition. find_mcp_server and find_best_mcp_server are read-only discovery tools. install_mcp_server installs a specified Registry name, GitHub URL, hosted URL, command, server.json, or MCP config; install_best_mcp_server researches and installs for a capability. Install tools may download and run third-party code and remain consent-gated and audited. The FlowSpec format is documented on POST /api/flow/compile and in the tools\' descriptions.',
        response: 'MCP JSON-RPC over Streamable HTTP (handled by your MCP client, not called directly).',
      },
    ],
  },
  {
    id: 'oauth',
    name: 'OAuth (for MCP)',
    description: 'OAuth authorization flow for MCP servers that require it. Tokens are stored server-side and never sent to the browser.',
    endpoints: [
      {
        method: 'POST',
        path: '/api/oauth/initiate',
        summary: 'Begin the OAuth flow for a server; dynamically registers a client and returns an authorization URL.',
        paramsLabel: 'Body',
        params: [{ name: 'serverName', type: 'string', required: true, description: 'MCP server to authorize.' }],
      },
      {
        method: 'GET',
        alsoMethods: ['POST'],
        path: '/api/oauth/callback',
        summary: 'OAuth redirect target; exchanges the code for tokens, updates the config, and redirects to /mcp.',
        notes: ['Tokens are persisted server-side only.'],
      },
      {
        method: 'POST',
        path: '/api/oauth/reset',
        summary: 'Clear a server\'s OAuth tokens and force re-authentication on the next connection.',
        paramsLabel: 'Body',
        params: [{ name: 'serverName', type: 'string', required: true, description: 'Server to reset.' }],
      },
    ],
  },
  {
    id: 'env',
    name: 'Environment & Secrets',
    description:
      'Global environment variables and server-side encryption operations. Secret values are encrypted at rest and masked as ******** in responses.',
    endpoints: [
      {
        method: 'GET',
        alsoMethods: ['POST'],
        path: '/api/env',
        summary: 'GET reads env vars (secrets masked); POST sets/deletes vars (secrets encrypted server-side).',
        paramsLabel: 'Body',
        params: [
          { name: 'action', type: '"set" | "setAll" | "delete"', required: true, description: 'Operation.' },
          { name: 'key', type: 'string', description: 'Variable name (set/delete).' },
          { name: 'value', type: 'string', description: 'Value; the placeholder ******** is ignored.' },
          { name: 'metadata', type: '{ isSecret: boolean }', description: 'Marks a value for encryption.' },
          { name: 'variables', type: 'object', description: 'setAll: the values to change by name. All others stay as they are.' },
          { name: 'remove', type: 'string[]', description: 'setAll: names to remove in the same save.' },
          { name: 'seen', type: 'object', description: 'setAll: the revision GET gave for each name, null for a new one. When one of them is different by now, nothing is saved and the answer is 409 VALUES_CHANGED_MEANWHILE with what is there.' },
        ],
        notes: ['GET masks secret values unless an internal includeSecrets flag is set; the browser never receives clear-text secrets.'],
      },
      {
        method: 'GET',
        path: '/api/encryption/secure',
        summary: 'How the saved keys of the workspace are protected, and whether they are locked.',
      },
      {
        method: 'POST',
        path: '/api/encryption/secure',
        summary:
          'Server-side encryption operations: initialize, authenticate, change_password, encrypt, verify_password, check_initialized, and status queries.',
        paramsLabel: 'Body',
        params: [{ name: 'action', type: 'string', required: true, description: 'One of the encryption actions.' }],
        notes: ['Passwords and tokens are handled here and stay server-side — never log or surface them in the UI.'],
      },
    ],
  },
  {
    id: 'storage',
    name: 'Storage & Backup',
    description: 'Generic key-value storage plus zip backup/restore of selected data.',
    endpoints: [
      {
        method: 'GET',
        alsoMethods: ['POST', 'DELETE'],
        path: '/api/storage',
        summary: 'GET loads an item by StorageKey (with optional default); POST saves; DELETE clears.',
        paramsLabel: 'Query',
        params: [
          { name: 'key', type: 'StorageKey', required: true, description: 'theme, living_world_enabled or speech_settings. Every other key is rejected; use its own route.' },
          { name: 'defaultValue', type: 'JSON', description: 'Returned when the key is missing (GET).' },
          { name: 'base', type: 'JSON', description: 'speech_settings only (POST body): the settings you started from. Only what is different in value is saved, and the answer holds what is saved now.' },
        ],
      },
      {
        method: 'GET',
        path: '/api/chat-imports',
        summary: 'List what this person brings in from other apps and how far each of it is.',
      },
      {
        method: 'POST',
        path: '/api/chat-imports',
        summary: 'Bring in the chats of a file: the export of ChatGPT, of Claude, or a backup of FLUJO.',
        paramsLabel: 'Body',
        params: [
          { name: 'uploadId', type: 'string', required: true, description: 'A file sent in parts to /api/uploads.' },
          { name: 'fileName', type: 'string', required: true, description: 'The name the person knows the file by.' },
        ],
        notes: ['Answers at once. The work goes on by itself after a restart, and when a full disk has room again.'],
      },
      {
        method: 'DELETE',
        path: '/api/chat-imports/{importId}',
        summary: 'Stop bringing in chats, or forget what was brought in. The chats that came stay.',
      },
      {
        method: 'GET',
        path: '/api/chat-imports/here',
        summary: 'List the chats of Claude Code and Codex on the computer FLUJO runs on.',
        paramsLabel: 'Query',
        params: [
          { name: 'apps', type: "'1'", description: 'Only which of the apps have chats, without opening any file.' },
        ],
      },
      {
        method: 'POST',
        path: '/api/chat-imports/here',
        summary: 'Bring in chats of that list.',
        paramsLabel: 'Body',
        params: [
          { name: 'chats', type: '{ id, title }[]', required: true, description: 'Ids of the list. Nothing else can be read this way.' },
        ],
      },
      {
        method: 'GET',
        path: '/api/backups',
        summary: 'List the backups and restores of this workspace and how far each of them is.',
      },
      {
        method: 'POST',
        path: '/api/backups',
        summary: 'Make a backup of any size in the background, or restore one.',
        paramsLabel: 'Body',
        params: [
          { name: 'selections', type: 'string[]', required: true, description: 'e.g. models, mcpServers, flows, chatHistory, settings.' },
          { name: 'from', type: '{ uploadId, fileName } | { backupId }', description: 'What to restore: a file sent in parts to /api/uploads, or a backup that is kept here.' },
        ],
        notes: ['Answers at once. The work goes on by itself after a restart, and when a full disk has room again.'],
      },
      {
        method: 'GET',
        path: '/api/backups/{backupId}/file',
        summary: 'Download a finished backup. A Range header goes on with an interrupted download.',
      },
      {
        method: 'POST',
        path: '/api/backups/{backupId}',
        summary: 'Try what did not work once more.',
      },
      {
        method: 'DELETE',
        path: '/api/backups/{backupId}',
        summary: 'Stop a backup or restore, or remove it with its file.',
      },
      {
        method: 'POST',
        path: '/api/backup',
        summary: 'Create a zip backup of selected items and download it.',
        paramsLabel: 'Body',
        params: [{ name: 'selections', type: 'string[]', required: true, description: 'e.g. models, mcpServers, flows, chatHistory, settings.' }],
        notes: ['Ordinary backups omit recognized credentials and encryption keys. Review user-authored text before sharing.'],
      },
      {
        method: 'POST',
        path: '/api/restore',
        summary: 'Restore data from a backup zip.',
        paramsLabel: 'Form data',
        params: [
          { name: 'file', type: 'File (zip)', required: true, description: 'Backup archive.' },
          { name: 'selections', type: 'JSON string[]', required: true, description: 'Which items to restore.' },
        ],
        notes: ['Check success, not only the HTTP status: partial restores return HTTP 200 with success:false. Status is complete, partial, failed or empty; selectionResults counts what came back and leftOut names what did not, with the reason. Keep the file after an incomplete result. Successful writes are not rolled back.'],
      },
    ],
  },
  {
    id: 'system',
    name: 'System & Updates',
    description: 'App initialization, working-directory info, repository operations, and self-update.',
    endpoints: [
      { method: 'GET', path: '/api/init', summary: 'Server-side initialization: verify storage and start enabled MCP servers.' },
      { method: 'GET', path: '/api/cwd', summary: 'Return the current working directory and the mcp-servers directory path.' },
      {
        method: 'GET',
        path: '/api/browse',
        summary:
          'List a directory of the machine running FLUJO, for the folder-picker dialogs (file-watch triggers, MCP server paths). Defaults to the home directory; includes available drives on Windows.',
        paramsLabel: 'Query',
        params: [{ name: 'path', type: 'string', description: 'Absolute directory path to list.' }],
        response: '{ path, parent, home, sep, drives, entries: [{ name, path, isDirectory }] }',
        notes: ['Exposes backend filesystem listings — like the rest of the API it assumes a single trusted user.'],
      },
      {
        method: 'POST',
        path: '/api/git',
        summary: 'Repository operations for MCP servers: clone, install, build, run, exists, readFile, listDir, list, checkUpdates, checkUpdatesBatch, pullUpdates.',
        paramsLabel: 'Body',
        params: [{ name: 'action', type: 'string', required: true, description: 'Operation to perform.' }],
      },
      {
        method: 'GET',
        alsoMethods: ['POST'],
        path: '/api/update',
        summary: 'GET says which version runs, which newer one is known and how renewing goes; it asks nobody outside. POST { action } does something about it: look (look now), renew (fetch the newest version beside this one and start it), stop (stop fetching it), later (stay quiet for a week), back (start the version before), say with on (turn the daily look on or off).',
        response: '{ currentVersion, kind, looks, saysNew, isFirst, lookedAt?, newest?, isLater, canRenew, command?, renewal?, working, stopping, asksPassword, problem?, before?, build }',
      },
    ],
  },
];

const p = (name: string, type: string, description: string, required = false): ApiParam => ({ name, type, required, description });

/**
 * Request and response details for endpoints whose curated entry lacked them
 * (#1278: some writes only said "POST"). Read from each route handler. Fields
 * here only fill gaps; a curated entry's own values always win.
 */
const REFERENCE_DETAILS: Record<string, Partial<ApiEndpoint>> = {
  'PATCH /api/workspaces': { paramsLabel: 'Body', params: [p('name', 'string', 'Technical workspace name (workspace.name).', true), p('title', 'string', 'New name for people; any text. Leave it out to change only roots.'), p('newName', 'string', 'Older field for title; with the same value as name and roots, only roots change.'), p('roots', 'string[]', 'Unique absolute folder paths (max 64); replaces the workspace roots.')], response: '{ workspace, workspaces } · 400 empty name or invalid roots · 404 · 503 layout unavailable' },
  'DELETE /api/workspaces': { paramsLabel: 'Body', params: [p('name', 'string', 'Workspace to delete.', true)], response: '{ deleted, workspaces } · 400 · 403 default workspace · 404 · 503' },
  'POST /api/workspaces/deleted/{name}': { requestBody: 'none' },
  'GET /api/trash': { paramsLabel: 'Query', params: [p('kind', 'string', "Only this kind: 'automation', 'automation-starts', 'ticket', 'persona' or 'persona-task'."), p('ownerId', 'string', 'Only what belonged to this one thing, like the tasks of one agent with memory.')], response: 'TrashEntry[]' },
  'DELETE /api/trash/{id}': { response: '{ deleted: true } · 404' },
  'POST /api/trash/{id}/restore': { requestBody: 'none', response: '{ restored: true, item: TrashEntry } · 404' },
  'POST /api/deletions': { paramsLabel: 'Body', params: [p('id', 'string', 'The name you give this deletion.', true), p('things', 'object[]', "What to delete: [{ kind, id, name }]. The kinds are 'agent', 'agent-with-memory', 'unfinished-agent', 'automation', 'app' and 'ai'.", true)] },
  'POST /api/deletions/{id}/undo': { requestBody: 'none' },
  'GET /api/tickets': { paramsLabel: 'Query', params: [p('status', "'open' | 'done'", 'Filter by status.'), p('label', 'string', 'Filter by label.'), p('search', 'string', 'Text search.'), p('locale', 'string', 'Search FLUJO’s own tickets as they read in this language, for example de.'), p('limit', 'integer', 'Page size (default 20).'), p('offset', 'integer', 'Page offset (default 0).'), p('presence', 'string', '1 returns only a count.')], response: '{ items: Ticket[], total, hasMore } · with presence=1: { count }' },
  'POST /api/tickets': { paramsLabel: 'Body', params: [p('message', 'string', '1–4000 characters.', true), p('labels', 'string[]', 'Up to 12 labels (a single string is accepted).'), p('title', 'string', 'Up to 120 characters.'), p('conversationId', 'string', 'Originating conversation.'), p('messageId', 'string', 'Originating message.'), p('flowId', 'string', 'Originating agent.'), p('nodeId', 'string', 'Originating node (max 128).'), p('source', "'agent' | 'host'", 'Who created the ticket.')] },
  'DELETE /api/tickets': { paramsLabel: 'Body', params: [p('ids', 'string[]', 'Ticket ids to delete.', true)], response: '{ deleted, errors, undoId } · 400 invalid ids' },
  'GET /v1/personas': { response: 'Persona[]' },
  'POST /v1/personas': { paramsLabel: 'Body', params: [p('name', 'string', '1–160 characters.', true), p('roleVersionId', 'string', 'Role version to create the Persona from.', true), p('id', 'string', 'Optional explicit id.'), p('coreFlowRef', 'string', 'Core agent reference.'), p('behaviorFlowRefs', 'string[]', 'Behavior agent references.'), p('appRefs', 'string[]', 'Connected app (MCP server) names.'), p('mission', 'string', 'Up to 20000 characters.'), p('presentation', 'object', '{ avatarUrl?, language? }'), p('autonomyLevel', "'locked' | 'learn_hints' | 'propose_overrides' | 'auto_apply_validated'", 'How the Persona may adapt.'), p('interruptionPolicy', "'queue' | 'related_only' | 'allow_urgent'", 'How new work interrupts.'), p('idempotencyKey', 'string', 'Deduplicates retries.'), p('initialMemories', 'object[]', 'Up to 100 { content, kind?, scope?, confidence?, importance?, sourceRefs? }.')], response: '201 PersonaBundle { persona, roleVersion, behaviorBindings, behaviorRevisions, appGrants, memoryItems, workItems, activities, mailboxItems, lease } · 400 · 404 role version · 409 conflict' },
  'GET /v1/roles': { paramsLabel: 'Query', params: [p('includeArchived', 'boolean', 'Include archived definitions.')], response: '{ roleDefinitions, roleVersions, roles: PublicRole[] }' },
  'POST /v1/roles': { paramsLabel: 'Body', params: [p('name', 'string', '1–160 characters.', true), p('prompt', 'string', '1–20000 characters.', true), p('id', 'string', 'Optional explicit id.'), p('suggestedApps', 'object[]', '{ mcpServerName } each.')], response: '201 PublicRole { id, name, prompt, suggestedApps, behaviors, archived, currentVersionId, createdAt, updatedAt } · 400 · 409 exists' },
  'POST /v1/chat/conversations': { paramsLabel: 'Body', params: [p('id', 'string', 'Conversation id.', true), p('flowId', 'string', 'Agent id; exactly null for a Persona chat.', true), p('title', 'string', 'Title (a default is used when omitted).'), p('createdAt', 'number', 'Epoch ms (defaults to now).'), p('updatedAt', 'number', 'Epoch ms (defaults to now).'), p('flowSnapshot', 'object', 'Inline agent for a Quick Chat.'), p('personaTargetId', 'string', 'Persona to talk to.'), p('personaBehaviorSlotKey', 'string', "Persona role or Behavior (default 'primary').")], response: '201 { id, title, flowId, createdAt, updatedAt, status, source, personaId?, personaBehaviorSlotKey? } · 400 · 404 Persona · 409' },
  'POST /v1/chat/conversations/{conversationId}/respond': { paramsLabel: 'Body', params: [p('action', "'approve' | 'reject' | 'elicitation-submit' | 'elicitation-cancel' | 'question-answer' | 'question-decline' | 'cancelToolCall'", 'What to answer.', true), p('toolCallId', 'string', 'Required for approve, reject and cancelToolCall.'), p('elicitationId', 'string', 'Required for elicitation-*.'), p('content', 'object', 'Form values for elicitation-submit.'), p('questionId', 'string', 'Required for question-*.'), p('answers', 'string[][]', 'Required for question-answer.'), p('human', 'object', 'For a Human step: { digest, value?, idempotencyKey? }. Approving needs the digest of what the person saw.')], response: '{ status, conversation_id, pendingToolCalls?, repeat?, chat_status? }: repeat when an earlier answer counts, chat_status when nothing goes on in the chat; or, once every pending call is handled, the chat-completion result · 400 · 404 nothing pending · 409 · 410 too late · 422 wrong answer' },
  'GET /api/needs-you': { paramsLabel: 'Query', params: [p('machines', "'none'", 'Leave out what waits on the linked machines.'), p('workspaces', "'all'", 'Every workspace, for who may use them all. A matter outside the default one has workspace; answer it with ?workspace=.')], response: "{ version, matters: [{ id, kind: 'question' | 'form' | 'approval' | 'task' | 'decision', source, chat, chatTitle?, helper?, workspace?, title, text, options?, schema?, actions, askedAt, machine?: { id, name, knownAt?, isAsleep? }, answeredAt? }] }" },
  'POST /api/needs-you/{id}': { paramsLabel: 'Body', params: [p('action', 'string', "One of the matter's actions. A decision about a call FLUJO was closed over has happened, again and stop; one about work that ended has retry and put-away.", true), p('answers', 'string[][]', 'For answer: the chosen options, one list per question.'), p('content', 'object', 'For submit on a form: its fields.'), p('digest', 'string', "For a Human step: options.digest from the list."), p('value', 'object | string', 'For a Human step: the answers or the changed text.'), p('id', 'string', 'For work that ended: an id made by you. The same one changes nothing, so a request without an answer can be sent again.')], response: '{ at: { matters }, answer: { action, answers? }, by? }, the answer that counted and, when it was given on another machine, its name · 202 kept until its machine is back · 400 · 403 a Persona matter from another computer · 404 nothing waits · 409 · 410 too late for a Human step · 422 wrong answer' },
  'GET /api/human-tasks': { paramsLabel: 'Query', params: [p('include', "'finished'", 'Also list steps that finished in the last 7 days, with their outcome.')], response: '{ tasks: [{ requestId, conversationId, flowId, nodeId, title, mode, status, createdAt, expiresAt?, outcome? }] }' },
  'GET /api/human-tasks/{requestId}': { response: '{ requestId, mode, title, prompt, candidate?, fields?, digest, expiresAt?, status, receipt? } · 403 · 404' },
  'POST /api/human-tasks/{requestId}': { paramsLabel: 'Body', params: [p('action', "'approve' | 'submit' | 'reject' | 'decline'", 'The answer.', true), p('digest', 'string', 'From the GET; needed to approve or submit.'), p('value', 'object | string', 'The answers (Fill in) or the changed text (Review and edit).'), p('idempotencyKey', 'string', 'The same key and answer return the first receipt.'), p('conversationId', 'string', 'Where you saw the step; used if the step list has no entry for it.')], response: '202 { status: "decided", repeat, receipt: { requestId, decisionId, outcome, decidedAt } } · 200 already used, or a Persona step its dispatcher took · 400 · 403 a Persona step from another computer · 404 · 409 changed or answered · 410 too late · 422 wrong answer' },
  'POST /v1/chat/conversations/{conversationId}/cancel': { requestBody: 'none', response: '{ success, message } (an unknown conversation is treated as already cancelled) · Persona: 200/202 { success, message, dispatch_id, dispatch_state } · 409 · 500' },
  'PUT /v1/chat/conversations/{conversationId}/breakpoints': { paramsLabel: 'Body', params: [p('breakpoints', 'string[]', 'Node ids to pause before.', true)], response: '{ success, breakpoints } · 400 · 404 · 409' },
  'POST /v1/chat/conversations/{conversationId}/debug/step': { requestBody: 'none', response: "{ status: 'paused_debug', conversation_id, debugState } or the chat-completion result · 404 · 409 not paused · 500" },
  'POST /v1/chat/conversations/{conversationId}/debug/continue': { requestBody: 'none', response: 'Same shapes as debug/step; runs to the next natural stop · 404 · 409 not paused · 500' },
  'PATCH /v1/chat/conversations/{conversationId}/edit-state': { paramsLabel: 'Body', params: [p('messageId', 'string', 'Message to edit (send with content).'), p('content', 'string', 'New message text.'), p('currentNodeId', 'string', 'Node to run next.')], response: '{ success, debugState } · 400 nothing to apply · 404 · 409 not paused' },
  'POST /api/websites': { paramsLabel: 'Body', params: [p('website', 'string', 'The website as browsers name it, for example https://example.com.', true)], response: 'The new list · 400' },
  'DELETE /api/websites': { paramsLabel: 'Query', params: [p('website', 'string', 'The website to take back.', true)], response: 'The new list' },
  'GET /api/model': { response: 'Model[] (credentials masked)' },
  'GET /api/model/{id}': { response: 'Model (credentials masked) · 404' },
  'POST /api/model/provider': { paramsLabel: 'Body', params: [p('baseUrl', 'string', 'Provider URL (not needed for native CLI/SDK profiles).'), p('modelId', 'string', 'Saved model whose stored key should be used.'), p('searchTerm', 'string', 'Filter (max 200).'), p('apiKey', 'string', 'Key for a model that is not saved yet; never echoed back.'), p('profileId', 'string', 'Provider profile id.'), p('keyChosenHere', 'boolean', 'The person chose the workspace variable in apiKey for this address. Otherwise a stored key is used only at the address and provider it was saved for.')], response: '{ models: [{ id, name, description?, contextWindow?, maxTokens?, reasoningEfforts?, serviceTiers? }] } · 400 · 500' },
  'POST /api/model/test': { paramsLabel: 'Body', params: [p('modelId', 'string', 'Saved model to test. The other fields replace its values.'), p('name', 'string', 'Technical name; needed without modelId.'), p('baseUrl', 'string', 'Address to test.'), p('provider', 'string', 'Provider to test.'), p('apiKey', 'string', 'Key for this test; never echoed back.'), p('keyChosenHere', 'boolean', 'The person chose the workspace variable in apiKey for this address. Otherwise a stored key is tested only at the address and provider it was saved for.')] },
  'GET /api/flow': { response: 'Flow[]' },
  'GET /api/flow/{id}': { response: 'Flow · 404' },
  'POST /api/flow/prompt-renderer': { paramsLabel: 'Body', params: [p('flowId', 'string', 'Agent id.', true), p('nodeId', 'string', 'Node to render.', true), p('options', 'object', '{ renderMode?, includeConversationHistory?, excludeModelPrompt?, excludeStartNodePrompt?, excludeSystemPrompt?, excludeSystemPromptSections? }')], response: '{ prompt } · 400 · 500' },
  'GET /api/planned-executions/{id}': { response: 'PlannedExecution · 404' },
  'GET /api/planned-executions/{id}/runs': { response: '{ runs: RunRecord[], older: number | null } (newest runs, oldest first; ask again with ?before=<older> for the runs before them) · 404' },
  'POST /api/planned-executions/{id}/run': { paramsLabel: 'Body', params: [p('wait', 'boolean', 'false answers 202 at once instead of waiting for the run (default true).'), p('interruptedRunId', 'string', 'With wait: false, runs a run that FLUJO did not finish once more, with the same data.')], response: '{ record: RunRecord } after the run finishes · 202 { queued, runId, queuedAt } · 404 · 500' },
  'POST /api/webhooks/mcp/{id}': { paramsLabel: 'Body', params: [p('(event)', 'object', 'eventId, name, timestamp and data, signed with webhook-id, webhook-timestamp and webhook-signature headers.', true)], response: '202 { accepted, runId } · 200 duplicate, steered into a running conversation, or { challenge } · 400 · 401 · 410 · 413 · 503' },
  'GET /api/mcp/servers/{name}/events': { response: '{ supported, channel, events, error? }' },
  'POST /api/webhooks/{id}': { paramsLabel: 'Body', params: [p('(payload)', 'object', 'Any JSON (or text) up to 256 KB, handed to the agent as trigger context.')], response: '202 { accepted: true, runId } · 400 · 401 token · 403 · 404 · 409 busy/disabled · 413 · 423 · 428 · 503' },
  'GET /api/mcp/servers': { response: 'MCPServerConfig[] (secret headers and client secrets masked)' },
  'GET /api/mcp/servers/{name}': { response: 'MCPServerConfig · 404 · 500' },
  'POST /api/mcp/servers/{name}/tools/{toolName}': { paramsLabel: 'Body', params: [p('args', 'object', 'Tool arguments.', true), p('timeout', 'number', 'Milliseconds.'), p('source', "'app'", 'Route through MCP App visibility checks.'), p('ownerScope', 'string', "Only with source 'app'.")], response: '{ success, data?, error? } with the tool result status (e.g. 408 on timeout) · 400' },
  'POST /api/mcp/test-connection': { paramsLabel: 'Body', params: [p('transport', 'string', 'The server configuration to test (an MCPServerConfig).', true), p('storedName', 'string', 'Name before editing, used to fill in masked secrets.')], response: 'Always 200 { success, data?, error? } · 400 missing transport · 500' },
  'POST /api/mcp/cancel': { paramsLabel: 'Body', params: [p('reason', 'string', "Defaults to 'User cancelled operation'; send {} for no reason.")], response: '{ success } · 400 missing serverName query · 403 · 404 not connected' },
  'POST /api/oauth/initiate': { paramsLabel: 'Body', params: [p('serverName', 'string', 'A streamable-HTTP MCP server.', true)], response: '{ authorizationUrl, serverName } or { alreadyAuthorized: true, serverName } · 400 · 404 · 409 in progress' },
  'GET /api/oauth/callback': { paramsLabel: 'Query', params: [p('code', 'string', 'Authorization code.'), p('state', 'string', 'OAuth state.'), p('error', 'string', 'Provider error.'), p('iss', 'string', 'Issuer.')], response: 'Redirect to /mcp with oauth_success=<server> or oauth_error=<reason>' },
  'POST /api/oauth/reset': { paramsLabel: 'Body', params: [p('serverName', 'string', 'Server whose stored OAuth tokens are removed.', true)], response: '{ success, message } · 400 · 404' },
  'GET /api/env': { paramsLabel: 'Query', params: [p('key', 'string', 'One variable.'), p('includeSecrets', 'boolean', 'Unmask secret values (local owner only).')], response: '{ variables: { [name]: { value, metadata, revision } } } or { value, metadata, revision } for one key; secrets masked by default' },
  'GET /api/encryption/secure': { response: '{ initialized, locked, protection, systemKey? }' },
  'POST /api/encryption/secure': { paramsLabel: 'Body', params: [p('action', "'status' | 'initialize' | 'initialize_default' | 'change_password' | 'authenticate' | 'logout' | 'encrypt' | 'verify_password' | 'check_initialized' | 'check_user_encryption' | 'get_encryption_type'", 'Operation; password-bearing actions take their password fields in the body.', true)], response: 'Depends on action, e.g. { initialized, locked, protection } for status, { success, token } for authenticate · 400 · 401 · 409 · 423' },
  'GET /api/storage': { paramsLabel: 'Query', params: [p('key', 'string', 'theme, living_world_enabled or speech_settings.', true), p('defaultValue', 'string', 'JSON value returned when the key is unset.')], response: '{ value } · 400 · 423 · 500' },
  'GET /api/chat-imports': { response: "{ imports: [{ id, createdAt, state: 'waiting' | 'running' | 'disk-full' | 'finished' | 'failed', problem, progress, title, came: [{ chat, title, isNew }], alreadyHere, damaged, notRead }], mayBringBackBackups }" },
  'POST /api/chat-imports': { paramsLabel: 'Body', params: [p('uploadId', 'string', 'A file sent in parts to /api/uploads.', true), p('fileName', 'string', 'The name of the file.', true)], response: '202 { import } · 400 · 404 · 507 disk full' },
  'DELETE /api/chat-imports/{importId}': { response: '204' },
  'GET /api/chat-imports/here': { paramsLabel: 'Query', params: [p('apps', "'1'", 'Only which of the apps have chats.')], response: '{ chats: [{ id, app, title, folder, at, bytes, here }], unreadable, isReading } or { apps } · 403' },
  'POST /api/chat-imports/here': { paramsLabel: 'Body', params: [p('chats', 'object[]', '{ id, title } of the list.', true)], response: '202 { import } · 400 · 403' },
  'GET /api/backups': { response: "{ backups: [{ id, kind: 'backup' | 'restore', state: 'waiting' | 'running' | 'disk-full' | 'finished' | 'failed', bytesDone, bytesTotal, size, leftOut, path }] } · 403 · 423" },
  'POST /api/backups': { paramsLabel: 'Body', params: [p('selections', 'string[]', "Any of 'models', 'mcpServers', 'flows', 'automations', 'chatHistory', 'settings', 'globalEnvVars'.", true), p('from', 'object', '{ uploadId, fileName } or { backupId } restores that file.')], response: '202 { backup } · 400 · 403 · 404 · 507 disk full' },
  'GET /api/backups/{backupId}/file': { response: 'application/zip; 206 for a Range · 403 · 404' },
  'POST /api/backups/{backupId}': { requestBody: 'none', response: '202 { backup } · 403 · 404' },
  'DELETE /api/backups/{backupId}': { response: '204 · 403' },
  'POST /api/backup': { paramsLabel: 'Body', params: [p('selections', 'string[]', "Any of 'models', 'mcpServers', 'flows', 'automations', 'chatHistory', 'settings', 'globalEnvVars'.", true)], response: 'application/zip (flujo-backup.zip), X-Flujo-Backup-Status: complete | partial; credentials omitted · 400 · 403 · 507' },
  'POST /api/restore': { paramsLabel: 'Form data', params: [p('file', 'file', 'The backup zip.', true), p('selections', 'string', 'JSON array of sections to restore.', true)], response: "{ success, status: 'complete' | 'partial' | 'failed' | 'empty', selectionResults, leftOut } · 400 · 403 · 500 · 507" },
  'GET /api/init': { response: '{ success, message } · 500 { success: false, error }' },
  'GET /api/cwd': { response: '{ success, cwd, mcpServersDir } · 500' },
  'POST /api/git': { paramsLabel: 'Body', params: [p('action', "'exists' | 'run' | 'install' | 'installStream' | 'clone' | 'build' | 'buildStream' | 'readFile' | 'listDir' | 'list' | 'checkUpdates' | 'checkUpdatesBatch' | 'pullUpdates'", 'Operation.', true), p('savePath', 'string', 'Repository folder (all actions except list and checkUpdatesBatch).'), p('repoUrl', 'string', 'Required for clone.'), p('branch', 'string', 'Clone branch.'), p('installCommand', 'string', 'For install.'), p('buildCommand', 'string', 'For build.'), p('runCommand', 'string', 'For run.'), p('args', 'string[]', 'For run.'), p('paths', 'string[]', 'Required for checkUpdatesBatch.')], response: 'Depends on action, e.g. { success, exists } · { success, path, relativePath, commandOutput } · NDJSON stream for install and build · 400 · 403 · 500' },
  'POST /mcp-proxy/{server}': { paramsLabel: 'Body', params: [p('jsonrpc', "'2.0'", 'MCP JSON-RPC message.', true), p('id', 'string', 'Request id (omit for notifications).'), p('method', 'string', 'initialize, tools/list, tools/call, resources/*', true), p('params', 'object', 'Method parameters.')], response: 'JSON-RPC response, or 202 for notifications · requires Accept: application/json, text/event-stream · 403 · 404 · 406 · 415' },
  'POST /mcp-flows': { paramsLabel: 'Body', params: [p('jsonrpc', "'2.0'", 'MCP JSON-RPC message.', true), p('id', 'string', 'Request id (omit for notifications).'), p('method', 'string', 'initialize, tools/list, tools/call', true), p('params', 'object', 'Method parameters.')], response: 'JSON-RPC response, or 202 for notifications · 403 · 413 · 500' },
};

/** The curated reference with every endpoint's request and response filled in. */
export const API_GROUPS: ApiGroup[] = CURATED_GROUPS.map(group => ({
  ...group,
  endpoints: group.endpoints.map(endpoint => {
    const details = REFERENCE_DETAILS[`${endpoint.method} ${endpoint.path}`];
    if (!details) return endpoint;
    const hasParams = Boolean(endpoint.params?.length);
    return {
      ...endpoint,
      ...(hasParams || !details.params ? {} : { params: details.params, paramsLabel: details.paramsLabel ?? endpoint.paramsLabel }),
      ...(endpoint.requestBody || hasParams || !details.requestBody ? {} : { requestBody: details.requestBody }),
      response: endpoint.response ?? details.response,
    };
  }),
}));
