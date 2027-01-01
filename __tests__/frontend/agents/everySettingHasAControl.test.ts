import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const read = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8');

/** The settings of a kind of step that the engine reads. */
function settingsOf(file: string, name: string): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
  const found = source.statements.find((statement): statement is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(statement) && statement.name.text === name);
  return found!.members.flatMap(({ name: member }) => member && ts.isIdentifier(member) ? [member.text] : []);
}

const FORMS = 'src/frontend/components/Agents/steps/forms';
/** The choice of jobs writes several settings at once through `withJobs`. */
const controls = [...readdirSync(path.join(process.cwd(), FORMS)).map(file => `${FORMS}/${file}`), 'src/frontend/components/Agents/steps/stepValues.ts'].map(read).join('\n');

/** Settings no person chooses in the editor, and why. */
const WITHOUT_CONTROL: Record<string, string> = {
  name: 'the field "Name of this step"',
  nameIsCustom: 'follows from the name',
  title: 'follows from the name',
  terminalRouting: 'set by FLUJO when it builds an agent',
  requireApprovalFor: 'set by agents FLUJO makes itself',
  toolSets: 'set by code that registers tools',
  workflowScript: 'the agent was made from a workflow',
  allowedTools: 'read from the connected apps',
  mcpNodes: 'the connected apps',
  resourceNodes: 'the connected files',
  compactionMode: 'holds for all agents in Settings',
  compactionKeepTokens: 'holds for all agents in Settings',
  detachedPollIntervalMs: 'a hint for programs that start work and leave',
  detachedMaxRuntimeMs: 'a hint for programs that start work and leave',
};

const TYPES = 'src/backend/execution/flow/types.ts';

it.each([
  [TYPES, 'StartNodeProperties'], [TYPES, 'ProcessNodeProperties'], [TYPES, 'SubflowNodeProperties'], [TYPES, 'MCPNodeProperties'], [TYPES, 'SignalNodeProperties'],
  ['src/utils/shared/humanStep.ts', 'HumanStepProperties'],
])('a person can choose every setting of %s %s', (file, name) => {
  const settings = settingsOf(file, name);
  expect(settings.length).toBeGreaterThan(0);
  const missing = settings.filter(setting => !(setting in WITHOUT_CONTROL) && !new RegExp(`\\b${setting}\\b`).test(controls));
  expect({ howToFix: `Give it a control in ${FORMS}.`, missing }).toEqual({ howToFix: `Give it a control in ${FORMS}.`, missing: [] });
});
