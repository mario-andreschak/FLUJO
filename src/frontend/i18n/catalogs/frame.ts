import type { MessageRow } from '../schema';

/** The column at the left of every page: where things are, and how the column opens and folds. Locale order: en, es, de, fr, it, pt, zh. */
export const frameMessageRows = {
  'frame.column': ['Left column', 'Columna izquierda', 'Linke Spalte', 'Colonne de gauche', 'Colonna sinistra', 'Coluna esquerda', '左侧栏'],
  'frame.places': ['Pages', 'Páginas', 'Seiten', 'Pages', 'Pagine', 'Páginas', '页面'],
  'frame.morePlaces': ['More pages', 'Más páginas', 'Weitere Seiten', 'Autres pages', 'Altre pagine', 'Mais páginas', '更多页面'],
  'frame.start': ['FLUJO: start', 'FLUJO: inicio', 'FLUJO: Start', 'FLUJO : accueil', 'FLUJO: inizio', 'FLUJO: início', 'FLUJO：开始'],
  'frame.fold': ['Make the column narrow', 'Estrechar la columna', 'Spalte schmal machen', 'Réduire la colonne', 'Restringi la colonna', 'Estreitar a coluna', '收窄侧栏'],
  'frame.unfold': ['Make the column wide', 'Ensanchar la columna', 'Spalte breit machen', 'Élargir la colonne', 'Allarga la colonna', 'Alargar a coluna', '展开侧栏'],
  'frame.width': ['Width of the column', 'Ancho de la columna', 'Breite der Spalte', 'Largeur de la colonne', 'Larghezza della colonna', 'Largura da coluna', '侧栏宽度'],
  'frame.menu': ['Open the menu', 'Abrir el menú', 'Menü öffnen', 'Ouvrir le menu', 'Apri il menu', 'Abrir o menu', '打开菜单'],
  'frame.needsYou.one': ['{count} chat needs you', '{count} chat te necesita', '{count} Chat braucht dich', '{count} chat a besoin de vous', '{count} chat ha bisogno di te', '{count} chat precisa de você', '{count} 个聊天需要你'],
  'frame.needsYou.other': ['{count} chats need you', '{count} chats te necesitan', '{count} Chats brauchen dich', '{count} chats ont besoin de vous', '{count} chat hanno bisogno di te', '{count} chats precisam de você', '{count} 个聊天需要你'],
  'frame.agents': ['Agents', 'Agentes', 'Agenten', 'Agents', 'Agenti', 'Agentes', '智能体'],
  'frame.withMemory': ['With memory', 'Con memoria', 'Mit Gedächtnis', 'Avec mémoire', 'Con memoria', 'Com memória', '有记忆的智能体'],
  'frame.automations': ['Automations', 'Automatizaciones', 'Automationen', 'Automatisations', 'Automazioni', 'Automações', '自动化'],
  'frame.apps': ['Apps', 'Apps', 'Apps', 'Apps', 'App', 'Apps', '应用'],
  'frame.models': ['AI models', 'Modelos de IA', 'KI-Modelle', 'Modèles d’IA', 'Modelli di IA', 'Modelos de IA', 'AI 模型'],
  'frame.machines': ['Machines', 'Máquinas', 'Rechner', 'Machines', 'Macchine', 'Máquinas', '机器'],
  'frame.usage': ['Usage', 'Consumo', 'Verbrauch', 'Consommation', 'Consumo', 'Consumo', '用量'],
  'frame.settings': ['Settings', 'Configuración', 'Einstellungen', 'Paramètres', 'Impostazioni', 'Configurações', '设置'],
  'frame.help': ['Help', 'Ayuda', 'Hilfe', 'Aide', 'Aiuto', 'Ajuda', '帮助'],
  'frame.world': ['World', 'Mundo', 'Welt', 'Monde', 'Mondo', 'Mundo', '世界'],
} satisfies Record<string, MessageRow>;
