import type { MessageRow } from '../schema';

// Columns: English, Spanish, German, French, Italian, Portuguese (Brazil), Simplified Chinese.
export const fleetIntroductionMessageRows = {
  'fleet.introductions.label': ['Introduce my machines to each other', 'Presentar mis máquinas entre sí', 'Meine Rechner miteinander bekannt machen', 'Présenter mes machines les unes aux autres', 'Presenta le mie macchine tra loro', 'Apresentar minhas máquinas umas às outras', '让我的机器互相认识'],
  'fleet.introductions.help': [
    "Machines whose settings you may change get connected with each other directly, so each one shows them all. They may read, chat, use AIs and apps and run work there, but never change settings or use logins.",
    "Las máquinas cuyos ajustes puedes cambiar se conectan entre sí directamente, así cada una las muestra todas. Allí pueden leer, chatear, usar IA y apps y ejecutar trabajo, pero nunca cambiar ajustes ni usar inicios de sesión.",
    "Rechner, deren Einstellungen du ändern darfst, werden direkt miteinander verbunden, sodass jeder alle zeigt. Sie dürfen dort lesen, chatten, KIs und Apps nutzen und Arbeit ausführen, aber nie Einstellungen ändern oder Anmeldungen nutzen.",
    "Les machines dont vous pouvez modifier les réglages se connectent directement entre elles, et chacune les affiche toutes. Elles peuvent y lire, discuter, utiliser des IA et des applis et lancer du travail, mais jamais modifier les réglages ni utiliser les connexions.",
    "Le macchine di cui puoi cambiare le impostazioni si collegano direttamente tra loro, così ognuna le mostra tutte. Lì possono leggere, chattare, usare IA e app ed eseguire lavori, ma mai cambiare impostazioni o usare accessi.",
    "As máquinas cujas configurações você pode mudar se conectam diretamente entre si, e cada uma mostra todas. Lá elas podem ler, conversar, usar IAs e apps e executar trabalho, mas nunca mudar configurações nem usar logins.",
    "你有权更改设置的机器会彼此直接连接，因此每台都会显示全部机器。它们可以在对方那里读取、对话、使用 AI 和应用并执行工作，但绝不会更改设置或使用登录。",
  ],
  'fleet.panel.introducedBy': ['Introduced by', 'Presentada por', 'Bekannt gemacht von', 'Présentée par', 'Presentata da', 'Apresentada por', '介绍方'],
  'fleet.panel.introducedByText': [
    "{name} connected this machine with this computer. Disconnect it or change what it may do here like any other.",
    "{name} conectó esta máquina con este ordenador. Desconéctala o cambia lo que puede hacer aquí como con cualquier otra.",
    "{name} hat diesen Rechner hier verbunden. Trenne ihn oder ändere, was er hier darf, wie bei jedem anderen.",
    "{name} a connecté cette machine à cet ordinateur. Déconnectez-la ou modifiez ce qu’elle peut faire ici comme pour toute autre.",
    "{name} ha collegato questa macchina a questo computer. Scollegala o cambia che cosa può fare qui come per ogni altra.",
    "{name} conectou esta máquina a este computador. Desconecte-a ou mude o que ela pode fazer aqui como qualquer outra.",
    "{name} 将这台机器连接到这台电脑。你可以像对待其他机器一样断开它，或更改它在这里可以做什么。",
  ],
  'fleet.activity.namedBy': [
    "{name} named this computer \"{newName}\"",
    "{name} llamó a este ordenador «{newName}»",
    "{name} hat diesen Rechner „{newName}“ genannt",
    "{name} a nommé cet ordinateur « {newName} »",
    "{name} ha chiamato questo computer “{newName}”",
    "{name} chamou este computador de “{newName}”",
    "{name} 将这台电脑命名为“{newName}”",
  ],
  'fleet.activity.namedHere': [
    "This computer is now called \"{newName}\"",
    "Este ordenador se llama ahora «{newName}»",
    "Dieser Rechner heißt jetzt „{newName}“",
    "Cet ordinateur s’appelle maintenant « {newName} »",
    "Questo computer ora si chiama “{newName}”",
    "Este computador agora se chama “{newName}”",
    "这台电脑现在名为“{newName}”",
  ],
  'fleet.activity.tookName': ['{name} now uses "{newName}" as its own name too', '{name} ahora también usa «{newName}» como su propio nombre', '{name} nennt sich jetzt auch selbst „{newName}“', '{name} utilise maintenant aussi « {newName} » comme son propre nom', '{name} ora usa «{newName}» anche come nome proprio', '{name} agora também usa "{newName}" como nome próprio', '{name} 现在也把“{newName}”用作自己的名字'],
  'fleet.activity.introduced': [
    "{name} was introduced to another of your machines: they are connected directly now",
    "{name} conoció a otra de tus máquinas: ahora están conectadas directamente",
    "{name} wurde mit einem anderen deiner Rechner bekannt gemacht: Sie sind jetzt direkt verbunden",
    "{name} a été présentée à une autre de vos machines : elles sont maintenant connectées directement",
    "{name} è stata presentata a un’altra delle tue macchine: ora sono collegate direttamente",
    "{name} foi apresentada a outra das suas máquinas: agora estão conectadas diretamente",
    "{name} 已与你的另一台机器相互介绍：它们现在直接连接",
  ],
} satisfies Record<string, MessageRow>;
