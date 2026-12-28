// How a person builds an agent on its page, for every journey that needs one.
import { runStep } from '../flujo-drive.mjs';

const WAIT = 120_000;
const click = (role, name, extra = {}) => ({ do: 'click', role, name, exact: true, timeout: WAIT, ...extra });

/** Everything on the page of an agent saves by itself; this waits until it has. */
export const SAVED = Object.freeze({ do: 'expect-no-text', text: 'Saving…', timeout: WAIT });

/** From the open sheet "New agent" to a saved agent on its own page. */
export function newAgentSteps({ name, instructions, app }) {
  return [
    click('button', 'Start with an empty agent', { exact: false }),
    { do: 'wait-for', role: 'textbox', name: 'What should it do?', timeout: WAIT },
    { do: 'fill', label: 'What should it do?', value: instructions },
    ...(app ? [click('button', 'Add an app'), click('menuitem', app, { exact: false }), { do: 'wait-for', role: 'button', name: `Remove ${app}`, timeout: WAIT }] : []),
    click('button', 'Untitled agent'),
    { do: 'fill', label: 'Name of the agent', value: name },
    { do: 'press', key: 'Enter' },
    { do: 'wait-for', role: 'button', name, timeout: WAIT },
    SAVED,
  ];
}

/** Opens the chat of an agent from the list, as "Chat" beside it does. */
export function chatSteps(name) {
  return [
    { do: 'goto', route: '/flows' }, click('link', name, { exact: false }), click('button', 'Chat'),
    { do: 'wait-for', role: 'button', name: `Who answers: ${name}`, timeout: WAIT },
  ];
}

export async function doSteps(page, steps, baseUrl, log) {
  for (const step of steps) await runStep(page, step, baseUrl, log);
}

/** Builds an agent and opens its chat. */
export async function buildAgentAndChat({ page, baseUrl, log, agent, isSheetOpen = false }) {
  if (!isSheetOpen) await runStep(page, { do: 'goto', route: '/flows?new=agent' }, baseUrl, log);
  await doSteps(page, [...newAgentSteps(agent), ...chatSteps(agent.name)], baseUrl, log);
}
