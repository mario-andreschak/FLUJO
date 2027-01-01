import type { SupportedLocale } from '@/frontend/i18n/locales';
import { catalogs } from '../helpers/catalogs';

/** `\b` sees no border beside a letter with an accent. Here it stands for each place where a letter meets none. */
const BORDER = String.raw`(?:(?<=\p{L})(?!\p{L})|(?<!\p{L})(?=\p{L}))`;
const withBorders = (word: RegExp) => new RegExp(word.source.replaceAll(String.raw`\b`, BORDER), `${word.flags}u`);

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
    { word: /\bajustes?\b/i, use: 'configuración' },
    { word: /\bcomputadoras?\b/i, use: 'ordenador' },
    { word: /\bconexi(?:ón|ones) de IA\b/i, use: 'modelo de IA' },
    { word: /(?<!\/)\bultrateams?\b|\benjambres?\b/i, use: 'equipo de IA' },
    { word: /\bexperimental(?:es)?\b|\bbeta\b/i, use: 'no such note: what is there works' },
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
    { word: /\b[Aa]ngehalten\b|\bAnhalten\b/, use: 'pausiert, Pausieren, or gestoppt' },
    { word: /Host-Zugriff/i, use: 'darf diesen Computer benutzen' },
    { word: /experimentell|\bBeta\b/i, use: 'no such note: what is there works' },
  ],
  fr: [
    { word: /\bconversations?\b|\bdiscussions?\b/i, use: 'chat' },
    { word: /\bflux de travail\b|\bworkflows?\b|\bsous-(?:flux|agents?)\b/i, use: 'agent, or assistant' },
    { word: /\bnœuds?\b/i, use: 'étape' },
    { word: /\bserveurs? MCP\b|\bapplications?\b|\bapplis?\b/i, use: 'app', fitsForDevelopers: true },
    { word: /\bréglages?\b/i, use: 'paramètres' },
    { word: /\bconnexions? (?:d’|à l’)IA\b/i, use: 'modèle d’IA' },
    { word: /(?<!\/)\bultrateams?\b|\bessaims?\b/i, use: 'équipe d’IA' },
    { word: /\bexpérimenta(?:le?s?|ux)\b|\bbêta\b/i, use: 'no such note: what is there works' },
  ],
  it: [
    { word: /\bconversazion[ei]\b/i, use: 'chat' },
    { word: /\bfluss[oi] di lavoro\b|\bworkflow\b|\bsotto-?(?:fluss[oi]|agent[ei])\b/i, use: 'agente, or aiutante' },
    { word: /\bnod[oi]\b|\bpassagg(?:io|i)\b(?! all’altra)/i, use: 'passo' },
    { word: /\bserver MCP\b|\bapplicazion[ei]\b/i, use: 'app', fitsForDevelopers: true },
    { word: /\bmodell[oi] (?:IA|AI)\b|\bconnession[ei] (?:IA|AI|di IA|all’IA)\b/i, use: 'modello di IA' },
    { word: /(?<!\/)\bultrateams?\b|\bsciam[ei]\b|\bteam (?:di )?(?:IA|AI)\b/i, use: 'squadra di IA' },
    { word: /\bdirectory\b/i, use: 'catalogo', fitsForDevelopers: true },
    { word: /\bare[ae] di lavoro\b|\bworkspaces?\b/i, use: 'spazio di lavoro', fitsForDevelopers: true },
    { word: /\bproviders?\b/i, use: 'fornitore', fitsForDevelopers: true },
    { word: /\bsperimental[ei]\b|\bbeta\b/i, use: 'no such note: what is there works' },
  ],
  pt: [
    { word: /\bconversas?\b/i, use: 'chat' },
    { word: /\bfluxos? de trabalho\b|\bfluxos\b|\bsub(?:fluxo|agente)s?\b/i, use: 'agente, or ajudante' },
    { word: /\bnós?\b|\betapas?\b/i, use: 'passo' },
    { word: /\bservidor(?:es)? MCP\b|\baplicativos?\b|\baplicaç(?:ão|ões)\b/i, use: 'app', fitsForDevelopers: true },
    { word: /\b(?:definiç(?:ão|ões)|ajustes?)\b/i, use: 'configurações' },
    { word: /\bficheiros?\b/i, use: 'arquivo' },
    { word: /\bpalavras?-passe\b/i, use: 'senha' },
    { word: /\belimin(?:ar|ado|ada|ados|adas)\b/i, use: 'excluir' },
    { word: /\bconex(?:ão|ões) (?:de|com a) IA\b/i, use: 'modelo de IA' },
    { word: /(?<!\/)\bultrateams?\b|\benxames?\b/i, use: 'equipe de IA' },
    { word: /\bexperimenta(?:l|is)\b|\bbeta\b/i, use: 'no such note: what is there works' },
  ],
  'zh-CN': [
    { word: /对话|会话/, use: '聊天' },
    { word: /\bAgents?\b|工作流|子智能体/, use: '智能体, or 助手' },
    { word: /节点/, use: '步骤' },
    { word: /MCP 服务器|应用程序/, use: '应用', fitsForDevelopers: true },
    { word: /计算机/, use: '电脑' },
    { word: /(?<!\/)ultrateam|蜂群/i, use: 'AI 团队' },
    { word: /您/, use: '你' },
    { word: /帐户/, use: '账户' },
    { word: /词元/, use: 'token' },
    { word: /构建者/, use: '执行者' },
    { word: /审查者/, use: '审核者' },
    { word: /回收站/, use: '最近删除, or 已删除的聊天' },
    { word: /实验性|测试版|\bbeta\b/i, use: 'no such note: what is there works' },
  ],
};

/** Old words in a sentence, each of which has to be found. */
const OLD_SENTENCES: Record<SupportedLocale, readonly string[]> = {
  en: ['Add a node here', 'Fleet (beta)'],
  es: ['Añade un nodo', 'La conversación', 'Función experimental', 'Inicia un Ultrateam', 'Un ajuste secreto', 'Otra computadora'],
  de: ['Startknoten', 'Neue Unterhaltung', 'Experimentelle Funktion', 'Ein Ultrateam starten', 'Alle Automationen sind angehalten'],
  fr: ['Ajoutez un nœud', 'Nouvelle conversation', 'Fonction expérimentale', 'Lancer un Ultrateam', 'Un réglage secret'],
  it: ['Il prossimo passaggio', 'Nuova conversazione', 'Funzione sperimentale', 'Avvia un Ultrateam', 'Un team di IA', 'Cerca nella directory', 'Area di lavoro', 'Altri provider'],
  pt: ['Adicione um nó aqui', 'Escolha o nó.', 'Nó inicial', 'Os nós do agente', 'Nova conversa', 'Função experimental', 'Inicie um Ultrateam', 'Um ajuste', 'Guardar ficheiro', 'Palavra-passe', 'Eliminar o teste'],
  'zh-CN': ['新会话', '添加节点', '实验性功能', '启动 Ultrateam', '您的消息', '免费帐户', '100 个词元', '一名构建者', '一名审查者', '移到回收站'],
};
const retiredIn = (locale: SupportedLocale, text: string) => RETIRED[locale].map((retired) => ({ ...retired, found: withBorders(retired.word).exec(text)?.[0] }))
  .filter(({ found }) => found !== undefined);

const WITHOUT_VALUES = /\{\w+\}/g;

const cases = (Object.keys(RETIRED) as SupportedLocale[]).map((locale) => [locale] as const);

describe('One word for one thing', () => {
  it.each(cases)('%s: the old words are found', (locale) => {
    expect(OLD_SENTENCES[locale].filter((sentence) => retiredIn(locale, sentence).length === 0)).toEqual([]);
  });

  it.each(cases)('%s: no text says it with an old word', (locale) => {
    const wrong = Object.entries(catalogs[locale]).flatMap(([key, text]) => {
      if (WORDS_PEOPLE_SEARCH_FOR.test(key)) return [];
      const shown = text.replace(WITHOUT_VALUES, '');
      return retiredIn(locale, shown)
        .filter(({ fitsForDevelopers }) => !(fitsForDevelopers && FOR_DEVELOPERS.test(key)))
        .map(({ found, use }) => `${key} says “${found}”. Say: ${use}.`);
    });

    expect(wrong).toEqual([]);
  });
});
