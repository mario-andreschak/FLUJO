import type { MessageRow } from '../schema';

export const settingsWordsMessageRows = {

  'settings.elsewhere': ['Somewhere else in FLUJO', 'En otra parte de FLUJO', 'An anderer Stelle in FLUJO', 'Ailleurs dans FLUJO', 'Altrove in FLUJO', 'Em outro lugar do FLUJO', '在 FLUJO 的其他位置'],
  'settings.elsewhere.tour': ['Tour through FLUJO', 'Visita guiada por FLUJO', 'Rundgang durch FLUJO', 'Visite guidée de FLUJO', 'Giro guidato di FLUJO', 'Visita guiada pelo FLUJO', 'FLUJO 导览'],
  'settings.elsewhere.models': ['Your AI models', 'Tus modelos de IA', 'Deine KI-Modelle', 'Vos modèles d’IA', 'I tuoi modelli di IA', 'Seus modelos de IA', '你的 AI 模型'],
  'settings.elsewhere.apps': ['Your apps, and what agents may do on this computer', 'Tus apps y lo que los agentes pueden hacer en este equipo', 'Deine Apps, und was Agenten auf diesem Computer dürfen', 'Vos apps, et ce que les agents peuvent faire sur cet ordinateur', 'Le tue app e cosa possono fare gli agenti su questo computer', 'Seus apps e o que os agentes podem fazer neste computador', '你的应用，以及智能体可以在这台电脑上做什么'],
  'settings.elsewhere.usage': ['What was used and what it cost', 'Qué se ha usado y cuánto ha costado', 'Was verbraucht wurde und was es kostet', 'Ce qui a été utilisé et ce que cela a coûté', 'Cosa è stato usato e quanto è costato', 'O que foi usado e quanto custou', '使用情况和费用'],
} satisfies Record<string, MessageRow>;
