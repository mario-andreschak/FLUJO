import type { MessageRow } from '../schema';

const m = (
  en: string,
  es: string,
  de: string,
  fr: string,
  it: string,
  pt: string,
  zh: string,
): MessageRow => [en, es, de, fr, it, pt, zh];

export const rolesMessageRows = {
  'roles.behavior.primary.name': m('Primary', 'Principal', 'Hauptaufgabe', 'Principal', 'Principale', 'Principal', '主要行为'),
  'roles.behavior.primary.description': m('Does the work the agent is given.', 'Hace el trabajo que recibe el agente.', 'Erledigt die Arbeit, die der Agent bekommt.', 'Fait le travail confié à l’agent.', 'Svolge il lavoro affidato all’agente.', 'Faz o trabalho que o agente recebe.', '完成交给智能体的工作。'),
  'roles.behavior.memory.name': m('Maintain memory', 'Mantener recuerdos', 'Erinnerungen pflegen', 'Entretenir la mémoire', 'Gestire i ricordi', 'Manter memórias', '维护记忆'),
  'roles.behavior.memory.description': m('Suggests useful memories after completed work.', 'Sugiere recuerdos útiles después de completar el trabajo.', 'Schlägt nach erledigten Aufgaben hilfreiche Erinnerungen vor.', 'Propose des souvenirs utiles après avoir terminé le travail.', 'Suggerisce ricordi utili dopo aver completato il lavoro.', 'Sugere memórias úteis após concluir o trabalho.', '完成工作后提出有用的记忆建议。'),
} satisfies Record<string, MessageRow>;
