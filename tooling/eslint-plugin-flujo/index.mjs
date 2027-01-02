// FLUJO's own lint rules. Each one exists because agents (or people) made the
// same mistake more than once. See "Corrections become checks" in AGENTS.md.
import actionIconsFromTable from './rules/action-icons-from-table.mjs';
import addressThroughHelper from './rules/address-through-helper.mjs';
import chatFolderImports from './rules/chat-folder-imports.mjs';
import contentDispositionThroughHelper from './rules/content-disposition-through-helper.mjs';
import agentOfChatThroughHelper from './rules/agent-of-chat-through-helper.mjs';
import conversationFilesThroughModule from './rules/conversation-files-through-module.mjs';
import createRequireThroughReflect from './rules/create-require-through-reflect.mjs';
import dateTimeThroughHelper from './rules/date-time-through-helper.mjs';
import disableNeedsReason from './rules/disable-needs-reason.mjs';
import dialogThroughShell from './rules/dialog-through-shell.mjs';
import fieldWithLabelAbove from './rules/field-with-label-above.mjs';
import fleetTargetFromFixedOrigin from './rules/fleet-target-from-fixed-origin.mjs';
import freeMemoryThroughHelper from './rules/free-memory-through-helper.mjs';
import heardAsSeen from './rules/heard-as-seen.mjs';
import hideReactFlowAttribution from './rules/hide-react-flow-attribution.mjs';
import jsonBodyThroughHelper from './rules/json-body-through-helper.mjs';
import lazyLoadNeedsBoundary from './rules/lazy-load-needs-boundary.mjs';
import letterKeysThroughHelper from './rules/letter-keys-through-helper.mjs';
import mcpFeatureDefaults from './rules/mcp-feature-defaults.mjs';
import noAgyCredentialAccess from './rules/no-agy-credential-access.mjs';
import noAdhocStartupErrorMatch from './rules/no-adhoc-startup-error-match.mjs';
import noBlurOrSlowMotion from './rules/no-blur-or-slow-motion.mjs';
import noCutTextWithoutFullText from './rules/no-cut-text-without-full-text.mjs';
import noDoubleCast from './rules/no-double-cast.mjs';
import noEndlessFileCopy from './rules/no-endless-file-copy.mjs';
import noFixedSleepInTests from './rules/no-fixed-sleep-in-tests.mjs';
import noFloatingOverContent from './rules/no-floating-over-content.mjs';
import oneFrameAroundPages from './rules/one-frame-around-pages.mjs';
import noHandRolledFileRetry from './rules/no-hand-rolled-file-retry.mjs';
import noLiteralOutputCap from './rules/no-literal-output-cap.mjs';
import noNodeVm from './rules/no-node-vm.mjs';
import noRawColourInUi from './rules/no-raw-colour-in-ui.mjs';
import noRawTimers from './rules/no-raw-timers.mjs';
import noServerActions from './rules/no-server-actions.mjs';
import noSyncChildProcess from './rules/no-sync-child-process.mjs';
import noSyncFs from './rules/no-sync-fs.mjs';
import noUnboundedChildWait from './rules/no-unbounded-child-wait.mjs';
import noWorkaroundComment from './rules/no-workaround-comment.mjs';
import ownerOnlyModeThroughHelper from './rules/owner-only-mode-through-helper.mjs';
import pageTestsShareEnvironment from './rules/page-tests-share-environment.mjs';
import personReturnsThroughHelper from './rules/person-returns-through-helper.mjs';
import processAliveThroughHelper from './rules/process-alive-through-helper.mjs';
import handoffNameThroughHelper from './rules/handoff-name-through-helper.mjs';
import queueThroughHelper from './rules/queue-through-helper.mjs';
import platformSkipNeedsBaseline from './rules/platform-skip-needs-baseline.mjs';
import newFolderThroughHelper from './rules/new-folder-through-helper.mjs';
import copyThroughHelper from './rules/copy-through-helper.mjs';
import realpathThroughHelper from './rules/realpath-through-helper.mjs';
import reasonThroughHelper from './rules/reason-through-helper.mjs';
import refusalAnsweredWhole from './rules/refusal-answered-whole.mjs';
import removeTestFoldersPatiently from './rules/remove-test-folders-patiently.mjs';
import routeOriginThroughHelper from './rules/route-origin-through-helper.mjs';
import routeRequestRequired from './rules/route-request-required.mjs';
import singleToolApprovalGate from './rules/single-tool-approval-gate.mjs';
import testWaitsWithoutTimes from './rules/test-waits-without-times.mjs';
import uiTextFromCatalogs from './rules/ui-text-from-catalogs.mjs';
import visuallyHiddenFromMui from './rules/visually-hidden-from-mui.mjs';
import websitesThroughDoor from './rules/websites-through-door.mjs';
import wheelStopThroughListener from './rules/wheel-stop-through-listener.mjs';
import viewsStayInTheirBox from './rules/views-stay-in-their-box.mjs';

const flujoPlugin = {
  meta: { name: 'eslint-plugin-flujo' },
  rules: {
    'action-icons-from-table': actionIconsFromTable,
    'address-through-helper': addressThroughHelper,
    'chat-folder-imports': chatFolderImports,
    'content-disposition-through-helper': contentDispositionThroughHelper,
    'agent-of-chat-through-helper': agentOfChatThroughHelper,
    'conversation-files-through-module': conversationFilesThroughModule,
    'create-require-through-reflect': createRequireThroughReflect,
    'date-time-through-helper': dateTimeThroughHelper,
    'disable-needs-reason': disableNeedsReason,
    'dialog-through-shell': dialogThroughShell,
    'field-with-label-above': fieldWithLabelAbove,
    'fleet-target-from-fixed-origin': fleetTargetFromFixedOrigin,
    'free-memory-through-helper': freeMemoryThroughHelper,
    'heard-as-seen': heardAsSeen,
    'hide-react-flow-attribution': hideReactFlowAttribution,
    'json-body-through-helper': jsonBodyThroughHelper,
    'lazy-load-needs-boundary': lazyLoadNeedsBoundary,
    'letter-keys-through-helper': letterKeysThroughHelper,
    'mcp-feature-defaults': mcpFeatureDefaults,
    'no-agy-credential-access': noAgyCredentialAccess,
    'no-adhoc-startup-error-match': noAdhocStartupErrorMatch,
    'no-blur-or-slow-motion': noBlurOrSlowMotion,
    'no-cut-text-without-full-text': noCutTextWithoutFullText,
    'no-double-cast': noDoubleCast,
    'no-endless-file-copy': noEndlessFileCopy,
    'no-fixed-sleep-in-tests': noFixedSleepInTests,
    'no-floating-over-content': noFloatingOverContent,
    'one-frame-around-pages': oneFrameAroundPages,
    'no-hand-rolled-file-retry': noHandRolledFileRetry,
    'no-literal-output-cap': noLiteralOutputCap,
    'no-node-vm': noNodeVm,
    'no-raw-colour-in-ui': noRawColourInUi,
    'no-raw-timers': noRawTimers,
    'no-server-actions': noServerActions,
    'no-sync-child-process': noSyncChildProcess,
    'no-sync-fs': noSyncFs,
    'no-unbounded-child-wait': noUnboundedChildWait,
    'no-workaround-comment': noWorkaroundComment,
    'owner-only-mode-through-helper': ownerOnlyModeThroughHelper,
    'page-tests-share-environment': pageTestsShareEnvironment,
    'person-returns-through-helper': personReturnsThroughHelper,
    'process-alive-through-helper': processAliveThroughHelper,
    'handoff-name-through-helper': handoffNameThroughHelper,
    'queue-through-helper': queueThroughHelper,
    'platform-skip-needs-baseline': platformSkipNeedsBaseline,
    'new-folder-through-helper': newFolderThroughHelper,
    'copy-through-helper': copyThroughHelper,
    'realpath-through-helper': realpathThroughHelper,
    'reason-through-helper': reasonThroughHelper,
    'refusal-answered-whole': refusalAnsweredWhole,
    'remove-test-folders-patiently': removeTestFoldersPatiently,
    'route-origin-through-helper': routeOriginThroughHelper,
    'route-request-required': routeRequestRequired,
    'single-tool-approval-gate': singleToolApprovalGate,
    'test-waits-without-times': testWaitsWithoutTimes,
    'ui-text-from-catalogs': uiTextFromCatalogs,
    'visually-hidden-from-mui': visuallyHiddenFromMui,
    'websites-through-door': websitesThroughDoor,
    'wheel-stop-through-listener': wheelStopThroughListener,
    'views-stay-in-their-box': viewsStayInTheirBox,
  },
};

export default flujoPlugin;
