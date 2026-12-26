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

export const agentBuildMessageRows = {
  ...waysMessageRows,
  ...checkMessageRows,
  ...mapMessageRows,
};
