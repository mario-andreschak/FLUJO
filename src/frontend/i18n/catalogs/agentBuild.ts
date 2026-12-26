import type { MessageRow } from '../schema';

/** Where an agent goes after a step, in the list, on the map and in the settings of a step. */
const waysMessageRows = {
  'agentBuild.answer.any': ['Whatever the answer is', 'Sea cual sea la respuesta', 'Egal, wie die Antwort ist', 'Quelle que soit la réponse', 'Qualunque sia la risposta', 'Seja qual for a resposta', '无论如何回答'],
  'agentBuild.answer.never': ['No answer leads here', 'Ninguna respuesta lleva aquí', 'Keine Antwort führt hierher', 'Aucune réponse ne mène ici', 'Nessuna risposta porta qui', 'Nenhuma resposta leva até aqui', '没有任何回答会到这里'],
  'agentBuild.goesOnWith': ['Goes on with {name}', 'Sigue con {name}', 'Geht weiter mit {name}', 'Continue avec {name}', 'Prosegue con {name}', 'Segue com {name}', '接着执行 {name}'],
  'agentBuild.stops': ['Stops with a message', 'Se detiene con un mensaje', 'Hört mit einer Nachricht auf', 'S’arrête avec un message', 'Si ferma con un messaggio', 'Para com uma mensagem', '停止并显示消息'],
  'agentBuild.apart': ['No way leads here, so the agent never does this:', 'Ningún camino lleva aquí, así que el agente nunca hace esto:', 'Kein Weg führt hierher, deshalb macht der Agent das nie:', 'Aucun chemin ne mène ici, l’agent ne fait donc jamais ceci :', 'Nessuna strada porta qui, quindi l’agente non fa mai questo:', 'Nenhum caminho leva até aqui, então o agente nunca faz isto:', '没有路径通到这里，所以智能体永远不会执行：'],
  'agentBuild.next': ['What comes next', 'Qué viene después', 'Was danach kommt', 'Ce qui vient ensuite', 'Cosa viene dopo', 'O que vem depois', '接下来'],
  'agentBuild.way.add': ['If … then', 'Si … entonces', 'Wenn … dann', 'Si … alors', 'Se … allora', 'Se … então', '如果……就'],
  'agentBuild.way.add.about': ['Goes another way when a rule fits or the AI decides so.', 'Va por otro camino cuando se cumple una regla o la IA lo decide.', 'Geht einen anderen Weg, wenn eine Regel passt oder die KI es so entscheidet.', 'Prend un autre chemin quand une règle s’applique ou que l’IA le décide.', 'Prende un’altra strada quando vale una regola o lo decide l’IA.', 'Segue outro caminho quando uma regra se aplica ou a IA decide.', '当规则符合或 AI 决定时走另一条路。'],
  'agentBuild.way.where': ['Where does it go then?', '¿Adónde va entonces?', 'Wohin geht es dann?', 'Où va-t-il alors ?', 'Dove va allora?', 'Para onde vai então?', '然后去哪里？'],
  'agentBuild.way.leadsTo': ['Where it goes then', 'Adónde va entonces', 'Wohin es dann geht', 'Où il va alors', 'Dove va allora', 'Para onde vai então', '然后去哪里'],
  'agentBuild.goal.new': ['A new step', 'Un paso nuevo', 'Ein neuer Schritt', 'Une nouvelle étape', 'Un nuovo passo', 'Um passo novo', '新步骤'],
  'agentBuild.goal.back': ['Go back to {name}', 'Volver a {name}', 'Zurück zu {name}', 'Revenir à {name}', 'Tornare a {name}', 'Voltar para {name}', '回到 {name}'],
  'agentBuild.goal.on': ['Go on with {name}', 'Seguir con {name}', 'Weiter mit {name}', 'Continuer avec {name}', 'Proseguire con {name}', 'Seguir com {name}', '接着执行 {name}'],
  'agentBuild.goal.end': ['End: the agent is done', 'Fin: el agente ha terminado', 'Ende: Der Agent ist fertig', 'Fin : l’agent a terminé', 'Fine: l’agente ha finito', 'Fim: o agente terminou', '结束：智能体完成'],
  'agentBuild.afterNo': ['After a no …', 'Tras un no …', 'Nach einem Nein …', 'Après un non …', 'Dopo un no …', 'Depois de um não …', '拒绝后……'],
  'agentBuild.afterNo.about': ['Goes back to an earlier step or somewhere else when you say no.', 'Vuelve a un paso anterior o va a otro sitio cuando dices que no.', 'Geht zu einem früheren Schritt zurück oder woandershin, wenn du Nein sagst.', 'Revient à une étape précédente ou va ailleurs quand vous dites non.', 'Torna a un passo precedente o va altrove quando dici di no.', 'Volta a um passo anterior ou vai para outro lugar quando você diz não.', '当你拒绝时，回到之前的步骤或去别处。'],
  'agentBuild.person.then': ['What happens then', 'Qué pasa después', 'Was dann passiert', 'Ce qui se passe ensuite', 'Cosa succede dopo', 'O que acontece depois', '之后会怎样'],
  'agentBuild.both': ['The line between {name} and this step leads both ways. This is what happens now:', 'La línea entre {name} y este paso va en los dos sentidos. Esto es lo que ocurre ahora:', 'Die Linie zwischen {name} und diesem Schritt führt in beide Richtungen. Das passiert jetzt:', 'La ligne entre {name} et cette étape va dans les deux sens. Voici ce qui se passe maintenant :', 'La linea tra {name} e questo passo va in entrambi i sensi. Ecco cosa succede adesso:', 'A linha entre {name} e este passo vai nos dois sentidos. É isto que acontece agora:', '{name} 与此步骤之间的线是双向的。现在的情况是：'],
  'agentBuild.both.one': ['{answer}: {then}', '{answer}: {then}', '{answer}: {then}', '{answer} : {then}', '{answer}: {then}', '{answer}: {then}', '{answer}：{then}'],
  'agentBuild.both.repair': ['Repair: a yes goes on, a no goes back', 'Reparar: un sí sigue, un no vuelve', 'Reparieren: Ein Ja geht weiter, ein Nein zurück', 'Réparer : un oui continue, un non revient', 'Ripara: un sì prosegue, un no torna indietro', 'Corrigir: um sim segue, um não volta', '修复：同意则继续，拒绝则返回'],
  'agentBuild.both.repaired': ['A yes goes on now, and a no goes back.', 'Ahora un sí sigue y un no vuelve.', 'Ein Ja geht jetzt weiter und ein Nein zurück.', 'Un oui continue maintenant, et un non revient.', 'Ora un sì prosegue e un no torna indietro.', 'Agora um sim segue e um não volta.', '现在同意会继续，拒绝会返回。'],
} satisfies Record<string, MessageRow>;

const checkMessageRows = {
  'agentBuild.check.stopAfterNo': ['Stop after a no', 'Detenerse tras un no', 'Nach einem Nein aufhören', 'Arrêter après un non', 'Fermarsi dopo un no', 'Parar depois de um não', '拒绝后停止'],
  'agentBuild.check.stopsNow': ['Without a yes it stops now.', 'Ahora se detiene sin un sí.', 'Ohne ein Ja hört er jetzt auf.', 'Sans un oui, il s’arrête maintenant.', 'Senza un sì ora si ferma.', 'Sem um sim, agora ele para.', '现在没有同意就会停止。'],
  'agentBuild.check.open': ['Open the step', 'Abrir el paso', 'Schritt öffnen', 'Ouvrir l’étape', 'Apri il passo', 'Abrir o passo', '打开步骤'],
} satisfies Record<string, MessageRow>;

const mapMessageRows = {
  'agentBuild.map.start': ['Start', 'Inicio', 'Start', 'Début', 'Inizio', 'Início', '开始'],
  'agentBuild.map.whichAnswer': ['Which answer is this line for?', '¿Para qué respuesta es esta línea?', 'Für welche Antwort ist diese Linie?', 'Pour quelle réponse est cette ligne ?', 'Per quale risposta è questa linea?', 'Para qual resposta é esta linha?', '这条线对应哪个回答？'],
  'agentBuild.map.backAfterNo': ['Go back here after a no', 'Volver aquí tras un no', 'Nach einem Nein hierher zurück', 'Revenir ici après un non', 'Tornare qui dopo un no', 'Voltar aqui depois de um não', '拒绝后回到这里'],
  'agentBuild.dot.in': ['The step before leads here', 'El paso anterior lleva aquí', 'Der Schritt davor führt hierher', 'L’étape d’avant mène ici', 'Il passo precedente porta qui', 'O passo anterior leva até aqui', '上一步通到这里'],
  'agentBuild.dot.out': ['Draw a line to the next step', 'Traza una línea hasta el paso siguiente', 'Zieh eine Linie zum nächsten Schritt', 'Tracez une ligne vers l’étape suivante', 'Traccia una linea verso il passo successivo', 'Trace uma linha até o próximo passo', '拉一条线到下一步'],
  'agentBuild.dot.app': ['Draw a line to an app', 'Traza una línea hasta una app', 'Zieh eine Linie zu einer App', 'Tracez une ligne vers une app', 'Traccia una linea verso un’app', 'Trace uma linha até um app', '拉一条线到应用'],
  'agentBuild.dot.file': ['Draw a line to a file', 'Traza una línea hasta un archivo', 'Zieh eine Linie zu einer Datei', 'Tracez une ligne vers un fichier', 'Traccia una linea verso un file', 'Trace uma linha até um arquivo', '拉一条线到文件'],
} satisfies Record<string, MessageRow>;

const tryMessageRows = {
  'agentBuild.try.from': ['Try from here', 'Probar desde aquí', 'Ab hier ausprobieren', 'Essayer à partir d’ici', 'Prova da qui', 'Testar a partir daqui', '从这里开始试'],
  'agentBuild.try.alone': ['Try this step alone', 'Probar solo este paso', 'Nur diesen Schritt ausprobieren', 'Essayer cette étape seule', 'Prova solo questo passo', 'Testar só este passo', '只试这一步'],
  'agentBuild.try.fromNow': ['This try starts at “{name}”.', 'Esta prueba empieza en «{name}».', 'Dieser Versuch beginnt bei „{name}“.', 'Cet essai commence à « {name} ».', 'Questa prova inizia da «{name}».', 'Este teste começa em “{name}”.', '这次试用从“{name}”开始。'],
  'agentBuild.try.aloneNow': ['This try does only “{name}”.', 'Esta prueba hace solo «{name}».', 'Dieser Versuch macht nur „{name}“.', 'Cet essai fait seulement « {name} ».', 'Questa prova fa solo «{name}».', 'Este teste faz só “{name}”.', '这次试用只执行“{name}”。'],
  'agentBuild.try.input': ['What you write is what the step gets.', 'Lo que escribes es lo que recibe el paso.', 'Was du schreibst, bekommt der Schritt.', 'Ce que vous écrivez est ce que l’étape reçoit.', 'Quello che scrivi è ciò che riceve il passo.', 'O que você escreve é o que o passo recebe.', '你写的内容就是这一步收到的内容。'],
  'agentBuild.try.whole': ['Try the whole agent instead', 'Probar mejor el agente entero', 'Lieber den ganzen Agenten ausprobieren', 'Essayer plutôt l’agent entier', 'Prova invece tutto l’agente', 'Testar o agente inteiro', '改为试用整个智能体'],
  'agentBuild.try.before': ['What it got before', 'Lo que recibió antes', 'Was er vorher bekam', 'Ce qu’elle a reçu avant', 'Cosa ha ricevuto prima', 'O que recebeu antes', '以前收到的内容'],
  'agentBuild.try.last': ['Last tries', 'Últimas pruebas', 'Letzte Versuche', 'Derniers essais', 'Ultime prove', 'Últimos testes', '最近的试用'],
  'agentBuild.newestNext': ['The agent was changed. Your next message uses its newest version.', 'El agente ha cambiado. Tu próximo mensaje usa su versión más nueva.', 'Der Agent wurde geändert. Deine nächste Nachricht nutzt die neueste Version.', 'L’agent a été modifié. Votre prochain message utilisera sa version la plus récente.', 'L’agente è stato modificato. Il tuo prossimo messaggio usa la versione più recente.', 'O agente foi alterado. Sua próxima mensagem usa a versão mais recente.', '智能体已更改。你的下一条消息会使用最新版本。'],
  'agentBuild.works': ['At work now', 'Trabajando ahora', 'Arbeitet gerade', 'Au travail', 'Al lavoro ora', 'Trabalhando agora', '正在工作'],
  'agentBuild.standIn': ['{other} could not answer, so {name} did.', '{other} no pudo responder, así que respondió {name}.', '{other} konnte nicht antworten, deshalb hat {name} geantwortet.', '{other} n’a pas pu répondre, {name} l’a fait.', '{other} non ha potuto rispondere, quindi ha risposto {name}.', '{other} não conseguiu responder, então {name} respondeu.', '{other} 无法回答，因此由 {name} 回答。'],
} satisfies Record<string, MessageRow>;

const refsMessageRows = {
  'agentBuild.refs.saved': ['Saved answers', 'Respuestas guardadas', 'Gespeicherte Antworten', 'Réponses enregistrées', 'Risposte salvate', 'Respostas salvas', '已保存的回答'],
  'agentBuild.refs.savedBy': ['Saved by “{name}”', 'La guarda «{name}»', 'Gespeichert von „{name}“', 'Enregistrée par « {name} »', 'Salvata da «{name}»', 'Salva por “{name}”', '由“{name}”保存'],
  'agentBuild.refs.more': ['More', 'Más', 'Mehr', 'Plus', 'Altro', 'Mais', '更多'],
  'agentBuild.refs.technical': ['Facts about the run, AIs, agents and chats', 'Datos de la ejecución, IA, agentes y chats', 'Angaben zum Lauf, KIs, Agenten und Chats', 'Infos sur l’exécution, IA, agents et discussions', 'Dati sull’esecuzione, IA, agenti e chat', 'Dados da execução, IAs, agentes e chats', '运行信息、AI、智能体和聊天'],
  'agentBuild.refs.technical.about': ['Only for special cases', 'Solo para casos especiales', 'Nur für besondere Fälle', 'Seulement pour des cas particuliers', 'Solo per casi particolari', 'Só para casos especiais', '仅用于特殊情况'],
  'agentBuild.refs.run': ['This run', 'Esta ejecución', 'Dieser Lauf', 'Cette exécution', 'Questa esecuzione', 'Esta execução', '本次运行'],
  'agentBuild.refs.steps': ['Steps of this agent', 'Pasos de este agente', 'Schritte dieses Agenten', 'Étapes de cet agent', 'Passi di questo agente', 'Passos deste agente', '此智能体的步骤'],
  'agentBuild.refs.ais': ['AIs', 'IA', 'KIs', 'IA', 'IA', 'IAs', 'AI'],
  'agentBuild.refs.current.conversation': ['This chat', 'Este chat', 'Dieser Chat', 'Cette discussion', 'Questa chat', 'Este chat', '此聊天'],
  'agentBuild.refs.current.flows': ['This agent', 'Este agente', 'Dieser Agent', 'Cet agent', 'Questo agente', 'Este agente', '此智能体'],
  'agentBuild.refs.current.node': ['This step', 'Este paso', 'Dieser Schritt', 'Cette étape', 'Questo passo', 'Este passo', '此步骤'],
  'agentBuild.refs.current.model': ['The AI of this step', 'La IA de este paso', 'Die KI dieses Schritts', 'L’IA de cette étape', 'L’IA di questo passo', 'A IA deste passo', '此步骤的 AI'],
  'agentBuild.refs.current.app': ['The app in use', 'La app en uso', 'Die benutzte App', 'L’app utilisée', 'L’app in uso', 'O app em uso', '正在使用的应用'],
  'agentBuild.refs.current.time': ['The time now', 'La hora actual', 'Die Uhrzeit', 'L’heure actuelle', 'L’ora attuale', 'A hora atual', '当前时间'],
  'agentBuild.refs.current.date': ['Today’s date', 'La fecha de hoy', 'Das Datum von heute', 'La date du jour', 'La data di oggi', 'A data de hoje', '今天的日期'],
  'agentBuild.refs.current.folder': ['The folder of this agent', 'La carpeta de este agente', 'Der Ordner dieses Agenten', 'Le dossier de cet agent', 'La cartella di questo agente', 'A pasta deste agente', '此智能体的文件夹'],
} satisfies Record<string, MessageRow>;

const builtMessageRows = {
  'agentBuild.built.starts': ['It starts by itself: {when}.', 'Se inicia solo: {when}.', 'Er startet von selbst: {when}.', 'Il démarre tout seul : {when}.', 'Si avvia da solo: {when}.', 'Começa sozinho: {when}.', '它会自动开始：{when}。'],
  'agentBuild.built.left': ['You still do this by hand:', 'Esto te queda por hacer a mano:', 'Das machst du noch von Hand:', 'Il vous reste à faire à la main :', 'Questo resta da fare a mano:', 'Isto ainda fica para você fazer à mão:', '还需要你手动完成：'],
  'agentBuild.built.noStart': ['It does not start by itself yet, because the automation could not be saved.', 'Todavía no se inicia solo, porque no se pudo guardar la automatización.', 'Er startet noch nicht von selbst, weil die Automation nicht gespeichert werden konnte.', 'Il ne démarre pas encore tout seul, car l’automatisation n’a pas pu être enregistrée.', 'Non si avvia ancora da solo, perché non è stato possibile salvare l’automazione.', 'Ainda não começa sozinho, porque não foi possível salvar a automação.', '它还不会自动开始，因为无法保存自动化。'],
  'agentBuild.built.toAutomations': ['Set up an automation', 'Configurar una automatización', 'Automation einrichten', 'Configurer une automatisation', 'Imposta un’automazione', 'Configurar uma automação', '设置自动化'],
  'agentBuild.built.problems': ['Something in it does not fit yet.', 'Algo todavía no encaja.', 'Etwas darin passt noch nicht.', 'Quelque chose ne va pas encore.', 'Qualcosa non va ancora bene.', 'Algo ainda não se encaixa.', '其中有些地方还不合适。'],
} satisfies Record<string, MessageRow>;

const versionMessageRows = {
  'agentBuild.versions.inUse': ['In use now', 'En uso ahora', 'Jetzt in Verwendung', 'Utilisée maintenant', 'In uso adesso', 'Em uso agora', '正在使用'],
  'agentBuild.versions.one': ['This version', 'Esta versión', 'Diese Version', 'Cette version', 'Questa versione', 'Esta versão', '此版本'],
  'agentBuild.versions.other': ['Compared with', 'Comparada con', 'Verglichen mit', 'Comparée à', 'Confrontata con', 'Comparada com', '对比'],
  'agentBuild.versions.title': ['Compare versions', 'Comparar versiones', 'Versionen vergleichen', 'Comparer des versions', 'Confronta le versioni', 'Comparar versões', '对比版本'],
  'agentBuild.versions.use': ['Use the version “{version}”', 'Usar la versión «{version}»', 'Version „{version}“ nehmen', 'Utiliser la version « {version} »', 'Usa la versione “{version}”', 'Usar a versão “{version}”', '使用版本“{version}”'],
  'agentBuild.versions.wayNew': ['New way: {ways}', 'Camino nuevo: {ways}', 'Neuer Weg: {ways}', 'Nouveau chemin : {ways}', 'Nuovo percorso: {ways}', 'Novo caminho: {ways}', '新增路径：{ways}'],
  'agentBuild.versions.wayGone': ['Way removed: {ways}', 'Camino quitado: {ways}', 'Weg entfernt: {ways}', 'Chemin retiré : {ways}', 'Percorso rimosso: {ways}', 'Caminho removido: {ways}', '移除路径：{ways}'],
  'agentBuild.versions.wayRule': ['Another rule for the way: {ways}', 'Otra regla para el camino: {ways}', 'Andere Regel für den Weg: {ways}', 'Autre règle pour le chemin : {ways}', 'Altra regola per il percorso: {ways}', 'Outra regra para o caminho: {ways}', '路径的规则已改：{ways}'],
  'agentBuild.versions.way': ['from “{from}” to “{to}”', 'de «{from}» a «{to}»', 'von „{from}“ zu „{to}“', 'de « {from} » à « {to} »', 'da “{from}” a “{to}”', 'de “{from}” para “{to}”', '从“{from}”到“{to}”'],
  'agentBuild.versions.wayAfter': ['from “{from}” to “{to}” ({answer})', 'de «{from}» a «{to}» ({answer})', 'von „{from}“ zu „{to}“ ({answer})', 'de « {from} » à « {to} » ({answer})', 'da “{from}” a “{to}” ({answer})', 'de “{from}” para “{to}” ({answer})', '从“{from}”到“{to}”（{answer}）'],
} satisfies Record<string, MessageRow>;

const aiMessageRows = {
  'agentBuild.cannot.waits': ['If it cannot answer, the run waits and tries again.', 'Si no puede responder, la ejecución espera y lo intenta de nuevo.', 'Wenn sie nicht antworten kann, wartet der Lauf und versucht es noch einmal.', 'Si elle ne peut pas répondre, l’exécution attend et réessaie.', 'Se non può rispondere, l’esecuzione aspetta e riprova.', 'Se não puder responder, a execução espera e tenta de novo.', '如果它无法回答，运行会等待并重试。'],
  'agentBuild.cannot.one': ['If it cannot answer, {name} takes over.', 'Si no puede responder, la sustituye {name}.', 'Wenn sie nicht antworten kann, übernimmt {name}.', 'Si elle ne peut pas répondre, {name} prend le relais.', 'Se non può rispondere, subentra {name}.', 'Se não puder responder, {name} assume.', '如果它无法回答，由 {name} 接手。'],
  'agentBuild.cannot.several': ['If it cannot answer, these take over one after the other: {names}.', 'Si no puede responder, la sustituyen una tras otra: {names}.', 'Wenn sie nicht antworten kann, übernehmen der Reihe nach: {names}.', 'Si elle ne peut pas répondre, celles-ci prennent le relais l’une après l’autre : {names}.', 'Se non può rispondere, subentrano una dopo l’altra: {names}.', 'Se não puder responder, estas assumem uma após a outra: {names}.', '如果它无法回答，由以下依次接手：{names}。'],
  'agentBuild.cannot.change': ['Change this', 'Cambiarlo', 'Ändern', 'Changer cela', 'Cambia', 'Mudar isso', '更改'],
  'agentBuild.cannot.circle': ['{names} replace each other in a circle. When none of them can answer, the run waits.', '{names} se sustituyen en círculo. Si ninguna puede responder, la ejecución espera.', '{names} ersetzen sich im Kreis. Wenn keine davon antworten kann, wartet der Lauf.', '{names} se remplacent en rond. Si aucune ne peut répondre, l’exécution attend.', '{names} si sostituiscono in cerchio. Se nessuna può rispondere, l’esecuzione aspetta.', '{names} se substituem em círculo. Quando nenhuma puder responder, a execução espera.', '{names} 相互循环接替。如果都无法回答，运行会等待。'],
} satisfies Record<string, MessageRow>;

export const agentBuildMessageRows = {
  ...aiMessageRows,
  ...versionMessageRows,
  ...builtMessageRows,
  ...refsMessageRows,
  ...tryMessageRows,
  ...waysMessageRows,
  ...checkMessageRows,
  ...mapMessageRows,
};
