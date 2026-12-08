// FLUJO uses Google Antigravity only through the official `agy` and the
// Agent Client Protocol (issue #1478). agy owns the Google sign-in: FLUJO never
// reads agy's sign-in files, never calls Google's internal Antigravity
// endpoints, and never makes agy identify itself as something else. Section 6
// of Google's Antigravity terms forbids reaching the service by other means
// than the ones Google offers, and FLUJO's own sign-in stop depends on agy
// being the only one holding the account.

import path from 'node:path';

const FORBIDDEN = [
  // Every name agy builds for its stored sign-in: antigravity-, jetski-standalone- or any other prefix.
  { pattern: /oauth-token(?:\.json)?$|(?:^|[\\/])acp_token\.json$/i, what: 'agy\'s stored Google sign-in' },
  { pattern: /cloudcode-pa|v1internal|oauth2\.googleapis\.com\/token/i, what: 'Google\'s internal Antigravity endpoint or its sign-in service' },
  { pattern: /--override_user_agent_name|--cloud_code_endpoint|--use_stubby_auth|--is_google_internal|--is_google3_workspace|^CLOUD_CODE_URL$/,
    what: 'a switch that changes how agy identifies itself or where it connects' },
  { pattern: /^SSH_CONNECTION$/, what: 'a variable that makes agy believe it runs on another computer' },
  { pattern: /^AGY_ACP_FORCE_FILE_STORAGE$/, what: 'a switch that moves agy\'s sign-in into a file FLUJO could read' },
];

const MESSAGE = 'FLUJO never touches {{what}}. agy owns the Google sign-in and FLUJO reaches Antigravity only through '
  + '`agy acp` (Antigravity terms, section 6; issue #1478). Use openAgyConnection or spawnAgy from '
  + 'src/backend/services/model/adapters/antigravityAcpConnection.ts and let agy sign in.';
const CLIENT_MESSAGE = 'FLUJO names itself to agy as "flujo" and nothing else (Antigravity terms, section 6; issue #1478). '
  + 'Set clientInfo.name to \'flujo\'.';

function stringValue(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

function keyName(node) {
  if (node.computed) return stringValue(node.key);
  return node.key.type === 'Identifier' ? node.key.name : stringValue(node.key);
}

const noAgyCredentialAccess = {
  meta: {
    type: 'problem',
    docs: { description: 'Reach Google Antigravity only through the official agy, never through its sign-in files or internal endpoints' },
    schema: [],
    messages: { forbidden: MESSAGE, clientName: CLIENT_MESSAGE },
  },
  create(context) {
    // Other programs FLUJO speaks to (Codex) have their own client names.
    const talksToAgy = /antigravity/i.test(path.basename(context.filename ?? ''));
    const check = (node, value) => {
      const hit = FORBIDDEN.find(entry => entry.pattern.test(value));
      if (hit) context.report({ node, messageId: 'forbidden', data: { what: hit.what } });
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
      Property(node) {
        if (!node.computed && node.key.type === 'Identifier') check(node.key, node.key.name);
        if (!talksToAgy || keyName(node) !== 'clientInfo' || node.value.type !== 'ObjectExpression') return;
        const named = node.value.properties.find(property => property.type === 'Property' && keyName(property) === 'name');
        if (named && stringValue(named.value) !== 'flujo') context.report({ node: named, messageId: 'clientName' });
      },
      MemberExpression(node) {
        if (!node.computed && node.property.type === 'Identifier') check(node.property, node.property.name);
      },
    };
  },
};

export default noAgyCredentialAccess;
