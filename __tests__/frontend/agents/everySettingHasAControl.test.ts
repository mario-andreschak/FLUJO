import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { STEP_FIELDS } from '@/frontend/components/Agents/steps/stepFields';
import type { Place } from '@/frontend/components/shared/setup/savedFields';
import type { NodeType } from '@/shared/types/flow';

const read = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8');

/** The settings of a kind of step that the engine reads. */
function settingsOf(file: string, name: string): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
  const found = source.statements.find((statement): statement is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(statement) && statement.name.text === name);
  return found!.members.flatMap(({ name: member }) => member && ts.isIdentifier(member) ? [member.text] : []);
}

const TYPES = 'src/backend/execution/flow/types.ts';
const TABLE = 'src/frontend/components/Agents/steps/stepFields.ts';

it.each<[NodeType, string, string]>([
  ['start', TYPES, 'StartNodeProperties'],
  ['process', TYPES, 'ProcessNodeProperties'],
  ['subflow', TYPES, 'SubflowNodeProperties'],
  ['mcp', TYPES, 'MCPNodeProperties'],
  ['signal', TYPES, 'SignalNodeProperties'],
  ['static', TYPES, 'StaticNodeProperties'],
  ['resource', TYPES, 'ResourceNodeProperties'],
  ['human', 'src/utils/shared/humanStep.ts', 'HumanStepProperties'],
])('the window of a %s step knows every setting of %s %s', (kind, file, name) => {
  const settings = settingsOf(file, name);
  expect(settings.length).toBeGreaterThan(0);
  const missing = settings.filter(setting => !Object.hasOwn(STEP_FIELDS[kind], setting));
  expect({ howToFix: `Say in ${TABLE} where a person finds it.`, missing }).toEqual({ howToFix: `Say in ${TABLE} where a person finds it.`, missing: [] });
});

const FORMS = 'src/frontend/components/Agents/steps/forms';
const files = [...readdirSync(path.join(process.cwd(), FORMS)).map(file => `${FORMS}/${file}`), 'src/frontend/components/Agents/steps/StepPanel.tsx'].map(read);
/** A form with several controls of one kind puts the name together. */
const isRegistered = (name: string) => files.some(file => file.includes(`'properties.${name}'`) || (file.includes('`properties.${') && file.includes(`'${name}'`)));

/** Older agents have these. The apps and files connected to a step say the same now, so here they have no effect. */
const WITHOUT_EFFECT = new Set(['mcpNodes', 'resourceNodes', 'allowedTools']);

const namesOf = (places: Readonly<Record<string, Place>>, before = ''): string[] => Object.entries(places).flatMap(([name, place]) => {
  if (place === 'own') return [`${before}${name}`];
  return typeof place === 'object' && 'inside' in place ? namesOf(place.inside, `${before}${name}.`) : [];
});

it.each(Object.keys(STEP_FIELDS) as NodeType[])('a form has a control for what it is said to have one for: %s', kind => {
  const missing = namesOf(STEP_FIELDS[kind]).filter(name => !WITHOUT_EFFECT.has(name) && !isRegistered(name));
  expect({ howToFix: `Give it a control in ${FORMS} and name it in useHasControl.`, missing }).toEqual({ howToFix: `Give it a control in ${FORMS} and name it in useHasControl.`, missing: [] });
});
