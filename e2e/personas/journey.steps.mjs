// Shared user actions. No fixture HTTP, storage writes, or internal IDs here.
// Uses the locator subset also available through the Codex CUA browser API.
export const names = Object.freeze({
  role: 'Journey teammate', persona: 'Journey Alex',
  prompt: 'Carry out the requested local acceptance task, using only the granted receipt App and specialist Behavior.',
});

export async function createRole(page) {
  await page.getByRole('link', { name: /^(New Role|Neue Rolle)$/ }).click();
  await page.getByRole('textbox', { name: /^(Role name|Name der Rolle)$/ }).fill(names.role);
  await page.getByRole('textbox', { name: /^(What should this Role do\?|Was soll diese Rolle tun\?)$/ }).fill(names.prompt);
  await page.getByRole('button', { name: /^(Choose Apps|Apps auswählen)$/ }).click();
  await page.getByRole('checkbox', { name: 'Journey receipt App', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Journey alternate App', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^(Close|Schließen)$/ }).click();
  await page.getByRole('button', { name: /^(Save Role|Rolle speichern)$/ }).click();
  await page.getByRole('heading', { name: names.role, exact: true }).waitFor({ state: 'visible' });
}

export async function createPersona(page) {
  // Personas sit in the Experimental menu of the section tabs (#1278).
  await page.getByRole('tab', { name: /^(Experimental|Experimentell)( · .+)?$/ }).click();
  await page.getByRole('menuitem', { name: 'Personas', exact: true }).click();
  await page.getByRole('button', { name: /^(Create Persona|Persona erstellen)$/ }).first().click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(names.persona);
  await page.getByRole('textbox', { name: /^(One-sentence purpose \(optional\)|Aufgabe in einem Satz \(optional\))$/ }).fill('Verify the local teammate journey.');
  const next = () => page.getByRole('button', { name: /^(Next|Weiter)$/ }).click();
  await next();
  await page.getByRole('radio', { name: names.role, exact: true }).click();
  await next();
  // The Role's suggestions are preselected; retain one and replace the other.
  await page.getByRole('checkbox', { name: 'Journey alternate App', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Journey replacement App', exact: true }).click();
  await next();
  await page.getByRole('button', { name: /^(Skip|Überspringen)$/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^(Create Persona|Persona erstellen)$/ }).click();
  await page.getByRole('heading', { name: names.persona, exact: true }).waitFor({ state: 'visible' });
}

const dialogClosed = page => page.getByRole('dialog').waitFor({ state: 'hidden' });
const openTab = (page, name) => page.getByRole('main').getByRole('tab', { name }).click();
async function fromMore(page, item, action) {
  await page.getByRole('button', { name: item }).click();
  await page.getByRole('menuitem', { name: action }).click();
}

export async function configureFlows(page) {
  await openTab(page, /^(Setup|Einrichtung)$/);
  await page.getByRole('button', { name: /^(Change|Ändern)$/ }).click();
  await page.getByRole('button', { name: /^(Use Journey model-ready Core|Journey model-ready Core verwenden)$/ }).click();
  await dialogClosed(page);
  await page.getByRole('button', { name: /^(Add ability|Fähigkeit hinzufügen)$/ }).click();
  await page.getByRole('button', { name: /^(Use Journey receipt specialist|Journey receipt specialist verwenden)$/ }).click();
  await dialogClosed(page);
  await page.getByRole('button', { name: /^Journey receipt specialist/ }).waitFor({ state: 'visible' });
}

export async function copySpecialist(page) {
  await fromMore(page, /^(More for|Mehr zu) Journey receipt specialist$/, /^(Choose another agent|Anderen Agenten wählen)$/);
  await page.getByRole('button', { name: /^(Own copy of|Eigene Kopie von) Journey receipt specialist$/ }).click();
  await dialogClosed(page);
  await page.getByText(/Journey receipt specialist Journey Alex/).waitFor({ state: 'visible' });
}

export async function addAndCorrectMemory(page) {
  await openTab(page, /^(Memory|Gedächtnis)$/);
  const add = scope => scope.getByRole('button', { name: /^(Add a note|Notiz hinzufügen)$/ }).first().click();
  const content = () => page.getByRole('textbox', { name: /^(What should it know\?|Was soll er wissen\?)/ });
  await add(page);
  await content().fill('The journey meeting is on Tuesday.');
  await add(page.getByRole('dialog'));
  await dialogClosed(page);
  await page.getByRole('link', { name: /^The journey meeting is on Tuesday\./ }).click();
  await content().fill('The journey meeting is on Wednesday.');
  await page.getByRole('dialog').getByRole('button', { name: /^(Save|Speichern)$/ }).click();
  await dialogClosed(page);
  await fromMore(page, /^(More for|Mehr zu) The journey meeting/, /^(Keep always in mind|Immer im Kopf behalten)$/);
  await page.getByRole('region', { name: /^(Always in mind|Immer im Kopf)/ }).waitFor({ state: 'visible' });
  await page.getByRole('link', { name: /^The journey meeting is on Wednesday\./ }).click();
  await page.getByRole('button', { name: /^(Earlier texts \(1\)|Frühere Texte \(1\))$/ }).click();
  await page.getByRole('dialog').getByText('The journey meeting is on Tuesday.', { exact: true }).waitFor({ state: 'visible' });
  await page.getByRole('dialog').getByRole('button', { name: /^(Close|Schließen)$/ }).click();
  await dialogClosed(page);
  await fromMore(page, /^(More for|Mehr zu) The journey meeting/, /^(No longer always in mind|Nicht mehr immer im Kopf)$/);
  await page.getByRole('region', { name: /^(Remembered|Gemerkt)/ }).waitFor({ state: 'visible' });
}

export async function forgetAndUndo(page) {
  await forget(page);
  await page.getByRole('button', { name: /^(Undo|Rückgängig)$/ }).last().click();
  await page.getByRole('region', { name: /^(Remembered|Gemerkt)/ }).waitFor({ state: 'visible' });
}

export async function forget(page) {
  await fromMore(page, /^(More for|Mehr zu) The journey meeting/, /^(Forget|Vergessen)$/);
  await page.getByRole('button', { name: /^(Forgotten|Vergessen) \(1\)$/ }).waitFor({ state: 'visible' });
}

export async function showForgotten(page) {
  await page.getByRole('button', { name: /^(Forgotten|Vergessen) \(1\)$/ }).click();
}

export async function saveTask(page) {
  await openTab(page, /^(Tasks|Aufgaben)$/);
  await page.getByRole('button', { name: /^(New task|Neue Aufgabe)$/ }).click();
  await page.getByRole('textbox', { name: /^(What is to be done\?|Was ist zu tun\?)/ }).fill('Journey saved receipt');
  await page.getByRole('textbox', { name: /^(Details|Einzelheiten)$/ }).fill('JOURNEY_TASK: obtain one receipt from the granted local App, then finish.');
  await page.getByRole('button', { name: /^(Add task|Aufgabe hinzufügen)$/ }).click();
  const next = page.getByRole('textbox', { name: /^(Next step|Nächster Schritt)$/ });
  await next.fill('Call the receipt App with JOURNEY_TASK.');
  await next.blur();
  await page.getByText(/^(Saved|Gespeichert)$/).waitFor({ state: 'visible' });
  await page.getByRole('dialog').getByRole('button', { name: /^(Close|Schließen)$/ }).click();
  await dialogClosed(page);
}

export async function sendChat(page, text) {
  await page.getByRole('button', { name: /^(Chat|Chatten)$/ }).click();
  // Conversation loading renders a composer before the Persona target is ready.
  // Wait for the visible target before entering the first message.
  await page.getByRole('button', { name: /^Journey Alex ·/ }).waitFor({ state: 'visible' });
  await page.getByRole('textbox', { name: /^(Message|Nachricht)$/ }).fill(text);
  await page.getByRole('button', { name: /^(Send message|Nachricht senden)$/ }).click();
}

export async function startTask(page) {
  await page.getByRole('button', { name: /^(Start|Starten)$/ }).click();
  await page.getByText(/^(Waits for its turn|Wartet, bis sie dran ist)$/).waitFor({ state: 'visible' });
}

export async function filterTaskHistory(page, since) {
  await openTab(page, /^(History|Verlauf)$/);
  await page.getByRole('combobox', { name: /^(Kind|Art)(?:\s|$)/ }).click();
  await page.getByRole('option', { name: /^(Task|Aufgabe)$/ }).click();
  await page.getByRole('combobox', { name: /^(Outcome|Ergebnis)(?:\s|$)/ }).click();
  await page.getByRole('option', { name: /^(Done|Fertig)$/ }).click();
  await page.getByLabel(/^(Since|Seit)$/).fill(since);
}

const moreForAgent = new RegExp(`^(More for|Mehr zu) ${names.persona}$`);

export async function previewExport(page) {
  await fromMore(page, moreForAgent, /^(Save its setup as a file|Einrichtung als Datei speichern)$/);
  await page.getByRole('button', { name: /^(Download file|Datei herunterladen)$/ }).waitFor({ state: 'visible' });
}

export async function deleteAgent(page) {
  await fromMore(page, moreForAgent, /^(Delete agent|Agent löschen)$/);
  await page.getByRole('button', { name: /^(Bring back|Zurückholen)$/ }).waitFor({ state: 'visible' });
}

export async function bringAgentBack(page) {
  await page.getByRole('button', { name: /^(Bring back|Zurückholen)$/ }).click();
  await page.getByRole('heading', { name: names.persona, exact: true }).waitFor({ state: 'visible' });
}
