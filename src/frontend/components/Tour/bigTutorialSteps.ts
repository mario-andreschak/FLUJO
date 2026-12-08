import type { TutorialProgress } from '@/shared/types/storage/storage';
import type { TranslationKey, TranslationValues } from '@/frontend/i18n';
import { TUTORIAL_CHAT_PROMPT, TUTORIAL_WEB_QUESTION } from './bigTutorialFlow';

export type BigTutorialAction = 'next' | 'start' | 'send-example' | 'check-apps' | 'finish';

export interface BigTutorialText {
  key: TranslationKey;
  values?: TranslationValues;
}

/** A fixed message, or one whose wording or values depend on the saved progress. */
export type BigTutorialCopy = TranslationKey | ((progress: TutorialProgress) => BigTutorialText);

export interface BigTutorialStep {
  id: string;
  path: string;
  route?: (progress: TutorialProgress) => string;
  target?: string | ((progress: TutorialProgress) => string | undefined);
  waitFor?: string;
  placement?: 'top' | 'bottom' | 'left' | 'right' | 'center';
  title: BigTutorialCopy;
  body: BigTutorialCopy;
  next?: string;
  back?: string;
  action?: BigTutorialAction;
  actionLabel?: TranslationKey;
  advanceOnTargetClick?: boolean;
  onEnter?: 'filter-chat-agent' | 'open-chat-flow-picker' | 'prepare-app-picker' | 'open-app-marketplace';
  nested?: 'install-web-app' | 'enable-web-app';
}

const editorRoute = (progress: TutorialProgress) =>
  progress.flowId
    ? `/flows?flow=${encodeURIComponent(progress.flowId)}&mode=edit`
    : '/flows';

const conversationRoute = (progress: TutorialProgress) =>
  progress.conversationId
    ? `/chat?conversation=${encodeURIComponent(progress.conversationId)}`
    : '/chat';

const attrValue = (value?: string) => (value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');

const appName = (key: TranslationKey, fallback: TranslationKey) =>
  (progress: TutorialProgress): BigTutorialText => progress.recommendedServerName
    ? { key, values: { app: progress.recommendedServerName } }
    : { key: fallback };

export const BIG_TUTORIAL_STEPS: BigTutorialStep[] = [
  {
    id: 'intro', path: '/', placement: 'center',
    title: 'tour.big.intro.title',
    body: 'tour.big.intro.body',
    next: 'go-to-chat', action: 'start', actionLabel: 'tour.big.intro.action',
  },
  {
    id: 'connect-ai', path: '/models', route: () => '/models?add=1',
    target: '[data-tour="ai-setup-wizard"]', placement: 'right',
    title: 'tour.big.connectAi.title',
    body: 'tour.big.connectAi.body',
    next: 'go-to-chat', action: 'start', actionLabel: 'tour.big.connectAi.action', back: 'intro',
  },
  {
    id: 'go-to-chat', path: '/', target: '[data-tour="nav-chat"]', placement: 'bottom',
    title: 'tour.big.goToChat.title',
    body: 'tour.big.goToChat.body',
    next: 'new-conversation', back: 'intro', advanceOnTargetClick: true,
  },
  {
    id: 'new-conversation', path: '/chat', target: '[data-tour="chat-new-conversation"]', placement: 'right',
    title: 'tour.big.newConversation.title',
    body: 'tour.big.newConversation.body',
    next: 'flow-picker-explain', back: 'go-to-chat', advanceOnTargetClick: true,
  },
  {
    id: 'flow-picker-explain', path: '/chat', route: conversationRoute,
    target: '[data-tour="chat-flow-picker"]', placement: 'bottom',
    title: 'tour.big.flowPickerExplain.title',
    body: 'tour.big.flowPickerExplain.body',
    next: 'open-flow-picker', back: 'new-conversation',
  },
  {
    id: 'open-flow-picker', path: '/chat', route: conversationRoute,
    target: '[data-tour="chat-flow-picker"]', placement: 'bottom',
    title: 'tour.big.openFlowPicker.title',
    body: 'tour.big.openFlowPicker.body',
    next: 'choose-chat', back: 'flow-picker-explain', advanceOnTargetClick: true,
  },
  {
    id: 'choose-chat', path: '/chat', route: conversationRoute,
    target: progress => progress.flowId
      ? `[data-tutorial-flow-id="${attrValue(progress.flowId)}"]`
      : undefined,
    placement: 'right', title: 'tour.big.chooseChat.title',
    body: 'tour.big.chooseChat.body',
    next: 'chat-overview', back: 'open-flow-picker', advanceOnTargetClick: true,
    onEnter: 'open-chat-flow-picker',
  },
  {
    id: 'chat-overview', path: '/chat', route: conversationRoute,
    target: '[data-tour="chat-flow-picker"]', placement: 'bottom',
    title: 'tour.big.chatOverview.title',
    body: 'tour.big.chatOverview.body',
    next: 'send-first-question', back: 'choose-chat',
  },
  {
    id: 'send-first-question', path: '/chat', route: conversationRoute,
    target: '[data-tour="chat-input"]', placement: 'top',
    title: 'tour.big.sendFirstQuestion.title',
    body: () => ({ key: 'tour.big.sendFirstQuestion.body', values: { question: TUTORIAL_WEB_QUESTION } }),
    next: 'wait-for-first-answer', back: 'chat-overview', action: 'send-example',
    actionLabel: 'tour.big.sendFirstQuestion.action',
  },
  {
    id: 'wait-for-first-answer', path: '/chat', route: conversationRoute, placement: 'center',
    waitFor: '[data-tutorial-chat-status="completed"]',
    title: 'tour.big.waitForFirstAnswer.title',
    body: 'tour.big.waitForFirstAnswer.body',
    next: 'plain-chat', back: 'send-first-question',
  },
  {
    id: 'plain-chat', path: '/chat', route: conversationRoute,
    target: '[data-tour="chat-messages"]', placement: 'left',
    title: 'tour.big.plainChat.title',
    body: 'tour.big.plainChat.body',
    next: 'why-apps', back: 'send-first-question',
  },
  {
    id: 'why-apps', path: '/chat', route: conversationRoute, placement: 'center',
    title: 'tour.big.whyApps.title',
    body: 'tour.big.whyApps.body',
    next: 'builder-shortcut', back: 'plain-chat',
  },
  {
    id: 'builder-shortcut', path: '/chat', route: conversationRoute,
    target: '[data-tour="chat-open-agent"]', placement: 'bottom',
    title: 'tour.big.builderShortcut.title',
    body: 'tour.big.builderShortcut.body',
    next: 'agents-navigation', back: 'why-apps',
  },
  {
    id: 'agents-navigation', path: '/chat', route: conversationRoute,
    target: '[data-tour="nav-flows"]', placement: 'bottom',
    title: 'tour.big.agentsNavigation.title', body: 'tour.big.agentsNavigation.body',
    next: 'agents-overview', back: 'builder-shortcut', advanceOnTargetClick: true,
  },
  {
    id: 'agents-overview', path: '/flows', target: '[data-tour="agents-search"]', placement: 'bottom',
    title: 'tour.big.agentsOverview.title',
    body: 'tour.big.agentsOverview.body',
    next: 'find-chat-agent', back: 'agents-navigation',
  },
  {
    id: 'find-chat-agent', path: '/flows', target: '[data-tour="agents-search"]', placement: 'bottom',
    title: 'tour.big.findChatAgent.title', body: 'tour.big.findChatAgent.body',
    next: 'edit-chat-agent', back: 'agents-overview', onEnter: 'filter-chat-agent',
  },
  {
    id: 'edit-chat-agent', path: '/flows',
    target: progress => progress.flowId
      ? `[data-tutorial-edit-flow-id="${attrValue(progress.flowId)}"]`
      : undefined,
    placement: 'top', title: 'tour.big.editChatAgent.title', body: 'tour.big.editChatAgent.body',
    next: 'builder-overview', back: 'find-chat-agent', advanceOnTargetClick: true,
  },
  {
    id: 'builder-overview', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-builder"]', placement: 'center',
    title: 'tour.big.builderOverview.title',
    body: 'tour.big.builderOverview.body',
    next: 'start-node', back: 'edit-chat-agent',
  },
  {
    id: 'start-node', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-start-node"]', placement: 'right', title: 'tour.big.startNode.title',
    body: 'tour.big.startNode.body', next: 'process-node', back: 'builder-overview',
  },
  {
    id: 'process-node', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-process-node"]', placement: 'right', title: 'tour.big.processNode.title',
    body: 'tour.big.processNode.body', next: 'finish-node', back: 'start-node',
  },
  {
    id: 'finish-node', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-finish-node"]', placement: 'right', title: 'tour.big.finishNode.title',
    body: 'tour.big.finishNode.body', next: 'select-process', back: 'process-node',
  },
  {
    id: 'select-process', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-process-node"]', placement: 'right', title: 'tour.big.selectProcess.title',
    body: 'tour.big.selectProcess.body',
    next: 'inspector', back: 'finish-node', advanceOnTargetClick: true,
  },
  {
    id: 'inspector', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-inspector"]', placement: 'left', title: 'tour.big.inspector.title',
    body: 'tour.big.inspector.body', next: 'task-prompt', back: 'select-process',
  },
  {
    id: 'task-prompt', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-task-prompt"]', placement: 'left', title: 'tour.big.taskPrompt.title',
    body: progress => {
      const prompt = progress.taskPrompt?.trim() || TUTORIAL_CHAT_PROMPT;
      const shortPrompt = prompt.length > 180 ? `${prompt.slice(0, 177)}…` : prompt;
      return { key: 'tour.big.taskPrompt.body', values: { prompt: shortPrompt } };
    },
    next: 'full-settings', back: 'inspector',
  },
  {
    id: 'full-settings', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-full-settings"], [data-tour="flow-process-node"]', placement: 'left',
    title: 'tour.big.fullSettings.title',
    body: 'tour.big.fullSettings.body',
    next: 'connected-apps', back: 'task-prompt',
  },
  {
    id: 'connected-apps', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-connected-apps"]', placement: 'left', title: 'tour.big.connectedApps.title',
    body: 'tour.big.connectedApps.body',
    next: 'open-app-picker', back: 'full-settings',
  },
  {
    id: 'open-app-picker', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-add-app"]', placement: 'left', title: 'tour.big.openAppPicker.title',
    body: 'tour.big.openAppPicker.body',
    next: 'suggest-app', back: 'connected-apps', advanceOnTargetClick: true,
  },
  {
    id: 'suggest-app', path: '/flows', route: editorRoute, placement: 'center',
    title: 'tour.big.suggestApp.title',
    body: 'tour.big.suggestApp.body',
    back: 'open-app-picker', action: 'check-apps', actionLabel: 'tour.big.suggestApp.action',
  },
  {
    id: 'connect-app', path: '/flows', route: editorRoute,
    target: progress => progress.recommendedServerName
      ? `[data-tutorial-server-name="${attrValue(progress.recommendedServerName)}"]`
      : undefined,
    placement: 'left', title: appName('tour.big.connectApp.title', 'tour.big.connectApp.titleFallback'),
    body: 'tour.big.connectApp.body',
    next: 'wait-for-app-connection', back: 'suggest-app', advanceOnTargetClick: true, onEnter: 'prepare-app-picker',
  },
  {
    id: 'wait-for-app-connection', path: '/flows', route: editorRoute, placement: 'center',
    waitFor: '[data-tutorial-app-connected="true"]', title: 'tour.big.waitForAppConnection.title',
    body: 'tour.big.waitForAppConnection.body',
    next: 'app-instructions', back: 'connect-app',
  },
  {
    id: 'app-instructions', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-task-prompt"]', placement: 'left', title: 'tour.big.appInstructions.title',
    body: 'tour.big.appInstructions.body',
    next: 'save-agent', back: 'wait-for-app-connection',
  },
  {
    id: 'save-agent', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-save"]', placement: 'bottom', title: 'tour.big.saveAgent.title',
    body: 'tour.big.saveAgent.body',
    next: 'wait-for-save', back: 'app-instructions', advanceOnTargetClick: true,
  },
  {
    id: 'wait-for-save', path: '/flows', route: editorRoute, placement: 'center',
    waitFor: '[data-tutorial-save-status="saved"]', title: 'tour.big.waitForSave.title',
    body: 'tour.big.waitForSave.body', next: 'return-to-chat', back: 'save-agent',
  },
  {
    id: 'return-to-chat', path: '/chat', route: conversationRoute,
    target: '[data-tour="chat-input"]', placement: 'top', title: 'tour.big.returnToChat.title',
    body: 'tour.big.returnToChat.body',
    next: 'send-second-question', back: 'wait-for-save',
  },
  {
    id: 'send-second-question', path: '/chat', route: conversationRoute,
    target: '[data-tour="chat-input"]', placement: 'top', title: 'tour.big.sendSecondQuestion.title',
    body: 'tour.big.sendSecondQuestion.body',
    next: 'wait-for-second-answer', back: 'return-to-chat', action: 'send-example',
    actionLabel: 'tour.big.sendSecondQuestion.action',
  },
  {
    id: 'wait-for-second-answer', path: '/chat', route: conversationRoute, placement: 'center',
    waitFor: '[data-tutorial-chat-status="completed"]',
    title: 'tour.big.waitForSecondAnswer.title', body: 'tour.big.waitForSecondAnswer.body',
    next: 'complete', back: 'send-second-question',
  },
  {
    id: 'complete', path: '/chat', route: conversationRoute, placement: 'center',
    title: 'tour.big.complete.title',
    body: 'tour.big.complete.body',
    back: 'send-second-question', action: 'finish', actionLabel: 'tour.big.complete.action',
  },

  // Nested prerequisite: install a suitable app. These steps intentionally
  // remain a normal tutorial path, but the overlay displays them one level in.
  {
    id: 'install-app-intro', path: '/mcp', target: '[data-tour="add-mcp-server"]', placement: 'bottom',
    title: 'tour.big.installAppIntro.title',
    body: 'tour.big.installAppIntro.body',
    next: 'install-app-marketplace', advanceOnTargetClick: true, nested: 'install-web-app',
  },
  {
    id: 'install-app-marketplace', path: '/mcp', target: '[data-tour="mcp-marketplace-tab"]', placement: 'bottom',
    title: 'tour.big.installAppMarketplace.title', body: 'tour.big.installAppMarketplace.body',
    next: 'install-app-search', back: 'install-app-intro', advanceOnTargetClick: true,
    onEnter: 'open-app-marketplace', nested: 'install-web-app',
  },
  {
    id: 'install-app-search', path: '/mcp', target: '[data-tour="mcp-marketplace-search"]', placement: 'bottom',
    title: 'tour.big.installAppSearch.title',
    body: 'tour.big.installAppSearch.body',
    back: 'install-app-marketplace', action: 'check-apps', actionLabel: 'tour.big.installAppSearch.action',
    onEnter: 'open-app-marketplace', nested: 'install-web-app',
  },

  // Nested prerequisite: a useful app exists but is currently switched off.
  {
    id: 'enable-app', path: '/mcp',
    target: progress => progress.recommendedServerName
      ? `[data-tutorial-server-toggle="${attrValue(progress.recommendedServerName)}"]`
      : undefined,
    placement: 'top', title: appName('tour.big.enableApp.title', 'tour.big.enableApp.titleFallback'),
    body: 'tour.big.enableApp.body',
    next: 'enable-app-check', advanceOnTargetClick: true, nested: 'enable-web-app',
  },
  {
    id: 'enable-app-check', path: '/mcp', placement: 'center',
    title: 'tour.big.enableAppCheck.title',
    body: 'tour.big.enableAppCheck.body',
    back: 'enable-app', action: 'check-apps', actionLabel: 'tour.big.enableAppCheck.action', nested: 'enable-web-app',
  },
  {
    id: 'return-to-app-picker', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-process-node"]', placement: 'right', title: 'tour.big.returnToAppPicker.title',
    body: 'tour.big.returnToAppPicker.body',
    next: 'return-select-process', advanceOnTargetClick: true,
  },
  {
    id: 'return-select-process', path: '/flows', route: editorRoute,
    target: '[data-tour="flow-add-app"]', placement: 'left', title: 'tour.big.returnSelectProcess.title',
    body: 'tour.big.returnSelectProcess.body', next: 'connect-app', back: 'return-to-app-picker', advanceOnTargetClick: true,
  },
];

export const BIG_TUTORIAL_STEP_BY_ID = new Map(BIG_TUTORIAL_STEPS.map(step => [step.id, step]));

export function resolveBigTutorialText(
  value: BigTutorialCopy,
  progress: TutorialProgress,
): BigTutorialText {
  return typeof value === 'function' ? value(progress) : { key: value };
}

export function resolveBigTutorialTarget(
  step: BigTutorialStep,
  progress: TutorialProgress,
): string | undefined {
  return typeof step.target === 'function' ? step.target(progress) : step.target;
}
