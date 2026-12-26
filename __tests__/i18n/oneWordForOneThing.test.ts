import type { SupportedLocale } from '@/frontend/i18n/locales';
import { catalogs } from '../helpers/catalogs';

interface RetiredWord { readonly word: RegExp; readonly use: string; readonly fitsForDevelopers?: true }

const FOR_DEVELOPERS = /^docs\./;
const WORDS_PEOPLE_SEARCH_FOR = /^settings\.words\./;

const RETIRED: Record<SupportedLocale, readonly RetiredWord[]> = {
  en: [
    { word: /\bconversations?\b|\bthreads?\b|\bquick chats?\b/i, use: 'chat' },
    { word: /\bflows?\b(?!-)|\bpersonas?\b/i, use: 'agent, or agent with memory' },
    { word: /\bbehaviou?rs?\b/i, use: 'ability' },
    { word: /\bnodes?\b(?!\.js)/i, use: 'step' },
    { word: /\bworkflows?\b|\bsub-?(?:flow|agent)s?\b|\blanes?\b/i, use: 'helper' },
    { word: /\bMCP (?:servers?|apps?)\b|\btool servers?\b|\bapplications?\b/i, use: 'app', fitsForDevelopers: true },
    { word: /\bprompts?\b/i, use: 'instructions, or request', fitsForDevelopers: true },
    { word: /\bexecutions?\b/i, use: 'run' },
    { word: /(?<!\/)\bultrateams?\b|\bswarms?\b|\bwaves?\b/i, use: 'AI team' },
    { word: /(?<!-)\bfleet\b|\bpeers?\b|\binstances?\b/i, use: 'machine, or this FLUJO' },
    { word: /\bmodel bindings?\b|\bAI (?:connections?|setups?)\b|\bprovider entr(?:y|ies)\b/i, use: 'AI model' },
    { word: /\bstatistics\b/i, use: 'usage' },
    { word: /\bhost access\b/i, use: 'may use this computer' },
    { word: /\bexperimental\b|\bbeta\b/i, use: 'no such note: what is there works' },
  ],
  es: [
    { word: /\bconversaci(?:ón|ones)\b/i, use: 'chat' },
    { word: /\bflujos? de trabajo\b|\bflujos\b|\bsub(?:flujo|agente)s?\b/i, use: 'agente, or ayudante' },
    { word: /\bnodos?\b/i, use: 'paso' },
    { word: /\bservidor(?:es)? MCP\b|\baplicaci(?:ón|ones)\b/i, use: 'app', fitsForDevelopers: true },
    { word: /\bajustes\b/i, use: 'configuración' },
    { word: /\bconexi(?:ón|ones) de IA\b/i, use: 'modelo de IA' },
  ],
  de: [
    { word: /Unterhaltung(?:en)?\b|Konversation/i, use: 'Chat' },
    { word: /\bFlows?\b(?!-)|\bPersonas?\b/, use: 'Agent, or Agent mit Gedächtnis' },
    { word: /Workflow|Subflow|Unter-?(?:Flow|agent|ablauf)|Sub-?agent/i, use: 'Helfer' },
    { word: /knoten/i, use: 'Schritt' },
    { word: /MCP-(?:Server|App)|(?:Tool|Werkzeug)-?Server|\bAnwendung(?:en)?\b/i, use: 'App', fitsForDevelopers: true },
    { word: /\bTools?\b/, use: 'Werkzeug', fitsForDevelopers: true },
    { word: /\bPrompts?\b/, use: 'Anweisungen, or Auftrag', fitsForDevelopers: true },
    { word: /Ausführung/i, use: 'Lauf' },
    { word: /Automatisierung/i, use: 'Automation' },
    { word: /(?<!\/)\bUltrateam|Schwarm|Schwärme/i, use: 'KI-Team' },
    { word: /Flotte|\bPeers?\b|Instanz|Maschine/i, use: 'Rechner, or dieses FLUJO' },
    { word: /KI-(?:Verbindung|Einrichtung)/i, use: 'KI-Modell' },
    { word: /Statistik/i, use: 'Verbrauch' },
    { word: /Einzelheiten/i, use: 'Details' },
    { word: /Host-Zugriff/i, use: 'darf diesen Computer benutzen' },
  ],
  fr: [
    { word: /\bconversations?\b|\bdiscussions?\b/i, use: 'chat' },
    { word: /\bflux de travail\b|\bworkflows?\b|\bsous-(?:flux|agents?)\b/i, use: 'agent, or assistant' },
    { word: /\bnœuds?\b/i, use: 'étape' },
    { word: /\bserveurs? MCP\b|\bapplications?\b|\bapplis?\b/i, use: 'app', fitsForDevelopers: true },
    { word: /\bréglages\b/i, use: 'paramètres' },
    { word: /\bconnexions? (?:d’|à l’)IA\b/i, use: 'modèle d’IA' },
  ],
  it: [
    { word: /\bconversazion[ei]\b/i, use: 'chat' },
    { word: /\bfluss[oi] di lavoro\b|\bworkflow\b|\bsotto-?(?:fluss[oi]|agent[ei])\b/i, use: 'agente, or aiutante' },
    { word: /\bnod[oi]\b|\bpassagg(?:io|i)\b(?! all’altra)/i, use: 'passo' },
    { word: /\bserver MCP\b|\bapplicazion[ei]\b/i, use: 'app', fitsForDevelopers: true },
    { word: /\bmodell[oi] (?:IA|AI)\b|\bconnession[ei] (?:IA|AI|di IA|all’IA)\b/i, use: 'modello di IA' },
  ],
  pt: [
    { word: /\bconversas?\b/i, use: 'chat' },
    { word: /\bfluxos? de trabalho\b|\bfluxos\b|\bsub(?:fluxo|agente)s?\b/i, use: 'agente, or ajudante' },
    { word: /\bnós? de\b|\bnó\b|\betapas?\b/i, use: 'passo' },
    { word: /\bservidor(?:es)? MCP\b|\baplicativos?\b|\baplicaç(?:ão|ões)\b/i, use: 'app', fitsForDevelopers: true },
    { word: /\b(?:definições|ajustes)\b/i, use: 'configurações' },
    { word: /\bconex(?:ão|ões) (?:de|com a) IA\b/i, use: 'modelo de IA' },
  ],
  'zh-CN': [
    { word: /对话|会话/, use: '聊天' },
    { word: /\bAgents?\b|工作流|子智能体/, use: '智能体, or 助手' },
    { word: /节点/, use: '步骤' },
    { word: /MCP 服务器|应用程序/, use: '应用', fitsForDevelopers: true },
    { word: /计算机/, use: '电脑' },
  ],
};

const WITHOUT_VALUES = /\{\w+\}/g;

const cases = (Object.keys(RETIRED) as SupportedLocale[]).map((locale) => [locale] as const);

describe('One word for one thing', () => {
  it.each(cases)('%s: no text says it with an old word', (locale) => {
    const wrong = Object.entries(catalogs[locale]).flatMap(([key, text]) => {
      if (WORDS_PEOPLE_SEARCH_FOR.test(key)) return [];
      const shown = text.replace(WITHOUT_VALUES, '');
      return RETIRED[locale]
        .filter(({ word, fitsForDevelopers }) => word.test(shown) && !(fitsForDevelopers && FOR_DEVELOPERS.test(key)))
        .map(({ word, use }) => `${key} says “${word.exec(shown)?.[0]}”. Say: ${use}.`);
    });

    expect(wrong).toEqual([]);
  });
});
