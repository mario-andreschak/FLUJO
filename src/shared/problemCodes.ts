/** Every reason FLUJO names when it says no. The row `problem.<code>` of the catalogs tells it to the person. */
export const PROBLEM_CODES = [
  'ADMIN_REQUIRED', 'HOST_ACCESS_REQUIRED', 'WORKSPACE_ADMIN_REQUIRED', 'TEAM_VIEW_ONLY', 'start-value', 'value-gone',
  'ACCOUNT_SIGN_IN_REQUIRED', 'OWNER_INACTIVE', 'THIS_COMPUTER_ONLY', 'COMPUTER_UNKNOWN', 'chat-works-elsewhere', 'message-already-read',
  'quick_chat_disabled', 'no_other_ai', 'protected', 'agent-name-needed', 'ai-connection-changed', 'MULTI_USER_OFF',
  'ACCOUNTS_CHANGED', 'SIGN_IN_BUSY', 'SIGN_IN_FAILED', 'SIGN_IN_SLOWED', 'ACCOUNT_DISABLED', 'ACCOUNTS_DAMAGED',
  'sign-in-name-invalid',
  'sign-in-name-taken', 'display-name-long', 'password-short', 'password-long', 'password-easy', 'last-admin',
  'person-gone', 'person-off', 'people-group-gone', 'people-group-owner-needed', 'people-group-owns',
  'token-needs-permission', 'WORKSPACE_NAME_REQUIRED', 'WORKSPACE_ALREADY_EXISTS', 'WORKSPACE_NOT_FOUND', 'UNKNOWN_WORKSPACE',
  'DEFAULT_WORKSPACE_PROTECTED', 'WORKSPACE_INVALID_ROOTS', 'folder-not-here', 'folder-not-allowed', 'DIRTY_WORKTREE',
  'INVALID_BRANCH', 'NOT_A_REPOSITORY', 'WORKTREE_EXISTS', 'NOT_A_WORKTREE', 'backup-gone', 'choose-something',
  'file-gone', 'OPTIONS_CHANGED', 'FLOW_DELETE_REFUSED', 'MCP_SERVER_DELETE_REFUSED', 'PACKAGE_UNINSTALL_REFUSED',
  'agent-not-readable', 'ai-gone', 'ai-key-unreadable', 'ai-key-needed', 'ai-without-tools', 'ai-is-stand-in',
  'ai-list-busy', 'PERSONA_RUNTIME_LOCK_TIMEOUT', 'agent-deleted-chat', 'agent-keeps-chat',
  'agent-changed-since-preview', 'app-gone', 'app-name-taken', 'app-off', 'app-updating',
  'app-source-unreadable', 'store-search-expired', 'automation-gone', 'automation-agent-deleted',
  'HISTORY_ENTRY_NOT_FOUND', 'EDIT_CONFLICT', 'TEAM_COPY_BUSY', 'TEAM_COPY_DEPENDENCIES',
  'SAME_WORKSPACE', 'answered-already', 'answer-too-large', 'chat-gone', 'message-gone', 'chat-still-works',
  'chat-went-on', 'files-not-restorable', 'answerer_missing', 'app_missing', 'app_not_reached', 'chat-has-several',
  'chat-has-one', 'agent-already', 'meeting-answering', 'meeting-needs-two', 'only-from-its-machine', 'team-gone',
  'team-over', 'team-member-gone', 'team-member-not-builder', 'team-member-stopped', 'team-machine-not-linked',
  'team-member-stays-here', 'team-one-lead-one-reviewer', 'team-only-builders-join', 'team-last-builder',
  'team-member-has-work', 'team-task-gone', 'team-job-stays', 'team-job-done', 'team-job-handed-in',
  'team-not-changed', 'team-not-started', 'team-says-something', 'package-gone', 'trash-gone', 'worker-mode',
  'GLOBAL_VARIABLE_NOT_SENT', 'ISOLATION_UNAVAILABLE', 'ISOLATION_POLICY_INVALID', 'HOST_POLICY_INVALID',
  'ISOLATION_RECONSENT_REQUIRED', 'HOST_CONSENT_REQUIRED', 'HOST_SOURCE_CHANGED', 'PERSONA_WORK_ITEM_CIRCLE',
  'address-invalid', 'address-unusable', 'set-by-administrator', 'not-a-bundle', 'invalid-manifest', 'unsafe-path',
  'disk-full', 'wrong-platform', 'unsupported-command', 'missing-entry-point', 'changed-since-review', 'invalid-name',
  'missing-config', 'invalid-config', 'host-install-blocked', 'invalid-signature',
  'agents-in-a-circle', 'step-leads-nowhere',
  'goal-over', 'goal-not-running', 'PERSONA_WORK_ITEM_BLOCKED', 'PERSONA_WORK_ITEM_NOT_ACTIONABLE',
  'PERSONA_GOAL_CONTROL_PENDING', 'PERSONA_LEARNING_DISABLED', 'STARTER_LOST_ACCESS', 'SIGN_IN_NOT_SET_UP',
  'name_collision', 'persona_unavailable', 'older-flujo-teams', 'older-flujo-in-step', 'older-flujo-delete',
] as const;

export type ProblemCode = typeof PROBLEM_CODES[number];

export const isProblemCode = (code: unknown): code is ProblemCode => (PROBLEM_CODES as readonly unknown[]).includes(code);
