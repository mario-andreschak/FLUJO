import { createTranslate } from './core';
import type { SupportedLocale } from './locales';
import { openingMessageRows } from './catalogs/opening';
import { globalMessageRows } from './catalogs/global';
import { sharedMessageRows } from './catalogs/shared';
import { settingsMessageRows } from './catalogs/settings';
import { systemKeyMessageRows } from './catalogs/systemKey';
import { modelsMessageRows } from './catalogs/models';
import { automationsMessageRows } from './catalogs/automations';
import { automationFormMessageRows } from './catalogs/automationForm';
import { automationPageMessageRows } from './catalogs/automationPage';
import { automationWordsMessageRows } from './catalogs/automationWords';
import { packagesMessageRows } from './catalogs/packages';
import { mcpMessageRows } from './catalogs/mcp';
import { mcpBundleMessageRows } from './catalogs/mcpBundles';
import { flowMessageRows } from './catalogs/flows';
import { chatMessageRows } from './catalogs/chat';
import { approvalMessageRows } from './catalogs/approvals';
import { flujoToolMessageRows } from './catalogs/flujoTools';
import { chatBoxMessageRows } from './catalogs/chatBox';
import { chatCardMessageRows } from './catalogs/chatCards';
import { chatDetailsMessageRows } from './catalogs/chatDetails';
import { filesMessageRows } from './catalogs/files';
import { chatListMessageRows } from './catalogs/chatList';
import { chatMeetingMessageRows } from './catalogs/chatMeeting';
import { chatPageMessageRows } from './catalogs/chatPage';
import { chatSetupMessageRows } from './catalogs/chatSetup';
import { aiModelsMessageRows } from './catalogs/aiModels';
import { appsAddMessageRows } from './catalogs/appsAdd';
import { appsMessageRows } from './catalogs/apps';
import { valuesMessageRows } from './catalogs/values';
import { bringInMessageRows } from './catalogs/bringIn';
import { chatSlashMessageRows } from './catalogs/chatSlash';
import { helpMessageRows } from './catalogs/help';
import { newVersionMessageRows } from './catalogs/newVersion';
import { settingsPageMessageRows } from './catalogs/settingsPage';
import { settingsStartMessageRows } from './catalogs/settingsStart';
import { settingsWordsMessageRows } from './catalogs/settingsWords';
import { ultrateamMessageRows } from './catalogs/ultrateam';
import { ultrateamTaskMessageRows } from './catalogs/ultrateamTasks';
import { docsMessageRows } from './catalogs/docs';
import { validationMessageRows } from './catalogs/validation';
import { ticketsMessageRows } from './catalogs/tickets';
import { trashMessageRows } from './catalogs/trash';
import { goneMessageRows } from './catalogs/gone';
import { agentBuildMessageRows } from './catalogs/agentBuild';
import { agentEditMessageRows } from './catalogs/agentEdit';
import { agentsMessageRows } from './catalogs/agents';
import { agentMemoryMessageRows, agentPageMessageRows, agentSetupMessageRows } from './catalogs/agentPage';
import { personasMessageRows } from './catalogs/personas';
import { rolesMessageRows } from './catalogs/roles';
import { harnessMessageRows } from './catalogs/harness';
import { peopleMessageRows } from './catalogs/people';
import { userAccountsMessageRows } from './catalogs/userAccounts';
import { tourMessageRows } from './catalogs/tour';
import { worldMessageRows } from './catalogs/world';
import { frameMessageRows } from './catalogs/frame';
import { workspaceMessageRows } from './catalogs/workspace';
import { fleetMessageRows } from './catalogs/fleet';
import { fleetProblemMessageRows } from './catalogs/fleetProblems';
import { fleetIntroductionMessageRows } from './catalogs/fleetIntroductions';
import { fleetInStepMessageRows } from './catalogs/fleetInStep';
import { machinesMessageRows } from './catalogs/machines';
import { machineChangeMessageRows } from './catalogs/machineChanges';
import { fleetReachMessageRows } from './catalogs/fleetReach';
import { phoneMessageRows } from './catalogs/phone';
import { startMessageRows } from './catalogs/start';
import { dataFolderMessageRows } from './catalogs/dataFolder';
import { usageMessageRows } from './catalogs/usage';
import { PLACE_IN_ROW, type MessageRow } from './schema';

/**
 * Message order is English, Spanish, German, French, Italian, Portuguese,
 * Simplified Chinese. Keeping each translation beside its source makes missing
 * locale entries impossible and keeps copy reviews pleasantly mechanical.
 */
export const messageRows = {
  ...openingMessageRows,
  'common.cancel': ['Cancel', 'Cancelar', 'Abbrechen', 'Annuler', 'Annulla', 'Cancelar', '取消'],
  'shell.skipToMessageBox': ['To the message box', 'Ir al cuadro de mensaje', 'Zum Nachrichtenfeld', 'Aller au champ de message', 'Vai alla casella del messaggio', 'Ir para a caixa de mensagem', '跳到消息框'],
  'shell.skipToContent': ['Skip to content', 'Saltar al contenido', 'Zum Inhalt springen', 'Aller au contenu', 'Vai al contenuto', 'Ir para o conteúdo', '跳到内容'],
  'shell.bootstrap.noAnswer': ['FLUJO did not answer for a minute. Check that it is still running, then retry.', 'FLUJO no respondió durante un minuto. Comprueba que sigue en marcha y vuelve a intentarlo.', 'FLUJO hat eine Minute lang nicht geantwortet. Prüfe, ob es noch läuft, und versuche es dann erneut.', 'FLUJO n’a pas répondu pendant une minute. Vérifiez qu’il fonctionne toujours, puis réessayez.', 'FLUJO non ha risposto per un minuto. Controlla che sia ancora in esecuzione, poi riprova.', 'O FLUJO não respondeu por um minuto. Verifique se ele ainda está em execução e tente novamente.', 'FLUJO 已有一分钟没有响应。请确认它仍在运行，然后重试。'],
  'shell.bootstrap.onlyItsComputer': ['This FLUJO is only open for the computer it runs on. You can change that there, in the settings under “Who can open FLUJO”.', 'Este FLUJO solo está abierto para el ordenador en el que se ejecuta. Puedes cambiarlo allí, en los ajustes, en «Quién puede abrir FLUJO».', 'Dieses FLUJO ist nur für den Computer offen, auf dem es läuft. Ändern kannst du das dort, in den Einstellungen unter „Wer FLUJO öffnen kann“.', 'Ce FLUJO n’est ouvert que pour l’ordinateur sur lequel il tourne. Vous pouvez changer cela là-bas, dans les réglages, sous « Qui peut ouvrir FLUJO ».', 'Questo FLUJO è aperto solo per il computer su cui è in esecuzione. Puoi cambiarlo lì, nelle impostazioni, in “Chi può aprire FLUJO”.', 'Este FLUJO só está aberto para o computador em que roda. Você pode mudar isso lá, nos ajustes, em “Quem pode abrir o FLUJO”.', '这个 FLUJO 只对运行它的电脑开放。你可以在那台电脑的设置中，在“谁可以打开 FLUJO”里更改。'],
  'shell.bootstrap.notAtThisAddress': ['This FLUJO does not open at this address. Who can open it is in its settings, under “Who can open FLUJO”.', 'Este FLUJO no se abre en esta dirección. Quién puede abrirlo se indica en sus ajustes, en «Quién puede abrir FLUJO».', 'Dieses FLUJO öffnet sich nicht unter dieser Adresse. Wer es öffnen kann, steht in seinen Einstellungen unter „Wer FLUJO öffnen kann“.', 'Ce FLUJO ne s’ouvre pas à cette adresse. Ses réglages indiquent, sous « Qui peut ouvrir FLUJO », qui peut l’ouvrir.', 'Questo FLUJO non si apre a questo indirizzo. Chi può aprirlo è indicato nelle sue impostazioni, in “Chi può aprire FLUJO”.', 'Este FLUJO não abre neste endereço. Quem pode abri-lo está nos ajustes dele, em “Quem pode abrir o FLUJO”.', '这个 FLUJO 不在此地址开放。谁可以打开它，见其设置中的“谁可以打开 FLUJO”。'],
  'shell.bootstrap.slow': ['FLUJO is taking longer than usual to answer. Still trying…', 'FLUJO está tardando más de lo habitual en responder. Seguimos intentándolo…', 'FLUJO braucht länger als sonst für eine Antwort. Wir versuchen es weiter…', 'FLUJO met plus de temps que d’habitude à répondre. Nouvel essai en cours…', 'FLUJO sta impiegando più del solito a rispondere. Continuiamo a provare…', 'O FLUJO está demorando mais que o normal para responder. Ainda tentando…', 'FLUJO 的响应时间比平时长，仍在重试…'],
  'shell.bootstrap.migrating': ['Verifying and migrating workspace data. Your files are safe; the first upgrade can take a while.', 'Verificando y migrando los datos del espacio de trabajo. Tus archivos están a salvo; la primera actualización puede tardar un poco.', 'Arbeitsbereichsdaten werden geprüft und übertragen. Deine Dateien sind sicher; die erste Aktualisierung kann eine Weile dauern.', 'Vérification et migration des données de l’espace de travail. Vos fichiers sont en sécurité ; la première mise à niveau peut prendre un moment.', 'Verifica e migrazione dei dati dello spazio di lavoro. I tuoi file sono al sicuro; il primo aggiornamento può richiedere un po’ di tempo.', 'Verificando e migrando os dados do espaço de trabalho. Seus arquivos estão seguros; a primeira atualização pode demorar um pouco.', '正在验证并迁移工作区数据。你的文件是安全的；首次升级可能需要一些时间。'],
  'shell.bootstrap.noWorkspace': ['There is no workspace you can open at the moment.', 'Ahora mismo no hay ningún espacio de trabajo que puedas abrir.', 'Im Moment gibt es keinen Arbeitsbereich, den du öffnen kannst.', 'Il n’y a pour l’instant aucun espace de travail que vous puissiez ouvrir.', 'Al momento non c’è nessuno spazio di lavoro che puoi aprire.', 'No momento não há nenhum espaço de trabalho que você possa abrir.', '目前没有你可以打开的工作区。'],
  'shell.bootstrap.noWorkspace.whoHelps': ['An admin or the owner of a team can let you in. FLUJO then opens here by itself.', 'Un administrador o el propietario de un equipo puede darte acceso. FLUJO se abrirá aquí por sí solo.', 'Ein Admin oder der Eigentümer eines Teams kann dich hineinlassen. FLUJO öffnet sich hier dann von selbst.', 'Un administrateur ou le propriétaire d’une équipe peut vous donner accès. FLUJO s’ouvrira alors ici tout seul.', 'Un amministratore o il proprietario di un team può farti entrare. FLUJO si aprirà qui da solo.', 'Um administrador ou o proprietário de uma equipe pode liberar o seu acesso. O FLUJO se abre aqui sozinho depois.', '管理员或团队所有者可以让你进入。之后 FLUJO 会在这里自动打开。'],
  'shell.bootstrap.retry': ['Retry', 'Reintentar', 'Erneut versuchen', 'Réessayer', 'Riprova', 'Tentar novamente', '重试'],
  'shell.bootstrap.otherPerson': ['Sign in as someone else', 'Iniciar sesión como otra persona', 'Als andere Person anmelden', 'Se connecter avec un autre compte', 'Accedi come un’altra persona', 'Entrar como outra pessoa', '以其他身份登录'],
  'shell.workspaceElsewhere.body': ['This tab is still on workspace “{current}”. Another tab switched to “{next}”.', 'Esta pestaña sigue en el espacio de trabajo «{current}». Otra pestaña cambió a «{next}».', 'Dieser Tab ist noch im Arbeitsbereich „{current}“. Ein anderer Tab hat zu „{next}“ gewechselt.', 'Cet onglet est toujours sur l’espace de travail « {current} ». Un autre onglet est passé à « {next} ».', 'Questa scheda è ancora nello spazio di lavoro “{current}”. Un’altra scheda è passata a “{next}”.', 'Esta aba ainda está no espaço de trabalho “{current}”. Outra aba mudou para “{next}”.', '此标签页仍在工作区“{current}”。另一个标签页已切换到“{next}”。'],
  'shell.workspaceElsewhere.switch': ['Switch this tab', 'Cambiar esta pestaña', 'Diesen Tab wechseln', 'Basculer cet onglet', 'Cambia questa scheda', 'Mudar esta aba', '切换此标签页'],
  'shell.workspaceElsewhere.stay': ['Stay here', 'Quedarse aquí', 'Hier bleiben', 'Rester ici', 'Resta qui', 'Ficar aqui', '留在这里'],
  'shell.error.title': ['The workspace hit a snag', 'El espacio de trabajo tuvo un problema', 'Im Arbeitsbereich ist ein Problem aufgetreten', 'Un problème est survenu dans l’espace de travail', 'Si è verificato un problema nello spazio di lavoro', 'O espaço de trabalho encontrou um problema', '工作区遇到了问题'],
  'shell.error.body': ['Your data is safe. Reload FLUJO to reconnect the interface to the local runtime.', 'Tus datos están seguros. Recarga FLUJO para volver a conectar la interfaz con el entorno local.', 'Deine Daten sind sicher. Lade FLUJO neu, um die Oberfläche wieder mit der lokalen Laufzeit zu verbinden.', 'Vos données sont en sécurité. Rechargez FLUJO pour reconnecter l’interface au moteur local.', 'I tuoi dati sono al sicuro. Ricarica FLUJO per riconnettere l’interfaccia al runtime locale.', 'Seus dados estão seguros. Recarregue o FLUJO para reconectar a interface ao ambiente local.', '你的数据是安全的。请重新加载 FLUJO，以将界面重新连接到本地运行环境。'],
  'shell.error.healing': ['Your data is safe. FLUJO reconnects to the local runtime by itself; you can also reload now.', 'Tus datos están seguros. FLUJO se vuelve a conectar al entorno local por sí solo; también puedes recargar ahora.', 'Deine Daten sind sicher. FLUJO verbindet sich von selbst wieder mit der lokalen Laufzeit; du kannst auch jetzt neu laden.', 'Vos données sont en sécurité. FLUJO se reconnecte tout seul au moteur local ; vous pouvez aussi recharger maintenant.', 'I tuoi dati sono al sicuro. FLUJO si riconnette da solo al runtime locale; puoi anche ricaricare adesso.', 'Seus dados estão seguros. O FLUJO se reconecta sozinho ao ambiente local; você também pode recarregar agora.', '你的数据是安全的。FLUJO 会自动重新连接到本地运行环境；你也可以现在重新加载。'],
  'shell.error.reload': ['Reload workspace', 'Recargar espacio de trabajo', 'Arbeitsbereich neu laden', 'Recharger l’espace de travail', 'Ricarica spazio di lavoro', 'Recarregar espaço de trabalho', '重新加载工作区'],
  'shell.workspaceNotFound.named': ['The workspace “{name}” in this link was not found. It may have been renamed or deleted.', 'No se encontró el espacio de trabajo «{name}» de este enlace. Puede que se haya renombrado o eliminado.', 'Der Arbeitsbereich „{name}“ aus diesem Link wurde nicht gefunden. Vielleicht wurde er umbenannt oder gelöscht.', 'L’espace de travail « {name} » de ce lien est introuvable. Il a peut-être été renommé ou supprimé.', 'Lo spazio di lavoro “{name}” di questo link non è stato trovato. Potrebbe essere stato rinominato o eliminato.', 'O espaço de trabalho “{name}” deste link não foi encontrado. Ele pode ter sido renomeado ou excluído.', '未找到此链接中的工作区“{name}”。它可能已被重命名或删除。'],
  'shell.workspaceNotFound.unnamed': ['The workspace in this link was not found.', 'No se encontró el espacio de trabajo de este enlace.', 'Der Arbeitsbereich aus diesem Link wurde nicht gefunden.', 'L’espace de travail de ce lien est introuvable.', 'Lo spazio di lavoro di questo link non è stato trovato.', 'O espaço de trabalho deste link não foi encontrado.', '未找到此链接中的工作区。'],
  'shell.workspaceNotFound.open': ['Open “{name}”', 'Abrir «{name}»', '„{name}“ öffnen', 'Ouvrir « {name} »', 'Apri “{name}”', 'Abrir “{name}”', '打开“{name}”'],
  'whereUsed.modelUnused': ['No agent works with it', 'Ningún agente trabaja con ella', 'Kein Agent arbeitet damit', 'Aucun agent ne travaille avec elle', 'Nessun agente ci lavora', 'Nenhum agente trabalha com ela', '没有智能体使用它'],
  'nav.settings': ['Settings', 'Configuración', 'Einstellungen', 'Paramètres', 'Impostazioni', 'Configurações', '设置'],
  'nav.quickActions': ['Quick actions', 'Acciones rápidas', 'Schnellaktionen', 'Actions rapides', 'Azioni rapide', 'Ações rápidas', '快捷操作'],
  'nav.quickActions.newChat': ['New chat', 'Nuevo chat', 'Neuer Chat', 'Nouveau chat', 'Nuova chat', 'Novo chat', '新聊天'],
  'nav.quickActions.mcpApp': ['MCP App', 'Aplicación MCP', 'MCP-App', 'Application MCP', 'App MCP', 'Aplicativo MCP', 'MCP 应用'],
  'nav.quickActions.mcpAppSummary': ['Favorite servers that publish apps', 'Servidores favoritos que publican aplicaciones', 'Favorisierte Server, die Apps veröffentlichen', 'Serveurs favoris qui publient des applications', 'Server preferiti che pubblicano app', 'Servidores favoritos que publicam aplicativos', '发布应用的收藏服务器'],
  'nav.quickActions.backAria': ['Back to quick actions', 'Volver a las acciones rápidas', 'Zurück zu den Schnellaktionen', 'Retour aux actions rapides', 'Torna alle azioni rapide', 'Voltar às ações rápidas', '返回快捷操作'],
  'nav.quickActions.loading': ['Discovering MCP Apps…', 'Buscando aplicaciones MCP…', 'MCP-Apps werden gesucht…', 'Découverte des applications MCP…', 'Ricerca app MCP…', 'Descobrindo aplicativos MCP…', '正在发现 MCP 应用…'],
  'nav.quickActions.refresh': ['Refresh apps', 'Actualizar aplicaciones', 'Apps aktualisieren', 'Actualiser les applications', 'Aggiorna app', 'Atualizar aplicativos', '刷新应用'],
  'nav.quickActions.empty': ['No favorite MCP Apps yet', 'Aún no hay aplicaciones MCP favoritas', 'Noch keine favorisierten MCP-Apps', 'Aucune application MCP favorite', 'Nessuna app MCP preferita', 'Ainda não há aplicativos MCP favoritos', '暂无收藏的 MCP 应用'],
  'nav.quickActions.emptyHelp': ['Favorite a server that has MCP Apps enabled and publishes at least one app.', 'Marca como favorito un servidor con aplicaciones MCP activadas que publique al menos una aplicación.', 'Favorisiere einen Server, der MCP-Apps aktiviert hat und mindestens eine App veröffentlicht.', 'Ajoutez aux favoris un serveur dont les applications MCP sont activées et qui publie au moins une application.', 'Aggiungi ai preferiti un server con le app MCP abilitate che pubblica almeno un’app.', 'Marque como favorito um servidor com Aplicativos MCP ativados que publique ao menos um aplicativo.', '请收藏一个已启用 MCP 应用并至少发布一个应用的服务器。'],
  'nav.quickActions.serverUnavailable': ['{server} is unavailable', '{server} no está disponible', '{server} ist nicht verfügbar', '{server} est indisponible', '{server} non è disponibile', '{server} está indisponível', '{server} 不可用'],
  'nav.quickActions.openApp': ['Open {app}', 'Abrir {app}', '{app} öffnen', 'Ouvrir {app}', 'Apri {app}', 'Abrir {app}', '打开 {app}'],
  'nav.quickActions.linkedTools': ['Linked tools for {app}', 'Herramientas vinculadas de {app}', 'Verknüpfte Tools für {app}', 'Outils liés à {app}', 'Strumenti collegati per {app}', 'Ferramentas vinculadas de {app}', '{app} 的关联工具'],
  'nav.quickActions.openTool': ['Start app for {tool}', 'Iniciar la aplicación para {tool}', 'App für {tool} starten', 'Démarrer l’application pour {tool}', 'Avvia l’app per {tool}', 'Iniciar aplicativo para {tool}', '为 {tool} 启动应用'],
  'language.title': ['Language', 'Idioma', 'Sprache', 'Langue', 'Lingua', 'Idioma', '语言'],
  'language.coming': ['FLUJO switches as soon as the words of this language have arrived.', 'FLUJO cambia en cuanto lleguen las palabras de este idioma.', 'FLUJO wechselt, sobald die Wörter dieser Sprache da sind.', 'FLUJO change dès que les mots de cette langue sont arrivés.', 'FLUJO cambia appena arrivano le parole di questa lingua.', 'O FLUJO muda assim que as palavras deste idioma chegarem.', '这种语言的文字一到，FLUJO 就会切换。'],
  'settings.title': ['Settings', 'Configuración', 'Einstellungen', 'Paramètres', 'Impostazioni', 'Configurações', '设置'],
  'settings.section.globalEnv': ['Values apps share', 'Valores que comparten las apps', 'Werte, die Apps teilen', 'Valeurs partagées par les apps', 'Valori condivisi dalle app', 'Valores que os apps compartilham', '应用共享的值'],
  'settings.section.encryption': ['Password and keys', 'Contraseña y claves', 'Passwort und Schlüssel', 'Mot de passe et clés', 'Password e chiavi', 'Senha e chaves', '密码与密钥'],
  'settings.section.theme': ['Appearance', 'Aspecto', 'Aussehen', 'Apparence', 'Aspetto', 'Aparência', '外观'],
  'settings.section.speech': ['Speaking instead of typing', 'Hablar en vez de escribir', 'Sprechen statt tippen', 'Parler au lieu d’écrire', 'Parlare invece di scrivere', 'Falar em vez de digitar', '说话代替打字'],
  'settings.section.updates': ['Updates', 'Actualizaciones', 'Aktualisierungen', 'Mises à jour', 'Aggiornamenti', 'Atualizações', '更新'],
  'settings.section.privacy': ['Counting how many use FLUJO', 'Contar cuántos usan FLUJO', 'Zählen, wie viele FLUJO nutzen', 'Compter qui utilise FLUJO', 'Contare quanti usano FLUJO', 'Contar quantos usam o FLUJO', '统计有多少人使用 FLUJO'],
  'settings.section.limits': ['What the AI gets to read', 'Lo que recibe la IA para leer', 'Was die KI zu lesen bekommt', 'Ce que l’IA reçoit à lire', 'Cosa riceve da leggere l’IA', 'O que a IA recebe para ler', 'AI 会读到什么'],
  'settings.section.month': ['Spending per month', 'Gastos por mes', 'Ausgaben pro Monat', 'Dépenses par mois', 'Spese al mese', 'Gastos por mês', '每月支出'],
  'feedback.title': ['Are you happy with FLUJO?', '¿Estás satisfecho con FLUJO?', 'Bist du mit FLUJO zufrieden?', 'Êtes-vous satisfait de FLUJO ?', 'Sei soddisfatto di FLUJO?', 'Você está satisfeito com o FLUJO?', '你对 FLUJO 满意吗？'],
  'feedback.description': ['Tell us what is working—or what could be better.', 'Cuéntanos qué funciona o qué podría mejorar.', 'Sag uns, was gut funktioniert oder besser sein könnte.', 'Dites-nous ce qui fonctionne ou ce qui pourrait être amélioré.', 'Dicci cosa funziona o cosa potrebbe migliorare.', 'Conte o que está funcionando ou o que poderia melhorar.', '告诉我们哪些方面做得好，或哪些方面可以改进。'],
  'feedback.yes': ['Yes', 'Sí', 'Ja', 'Oui', 'Sì', 'Sim', '是'],
  'feedback.yesAria': ['Yes, I am happy', 'Sí, estoy satisfecho', 'Ja, ich bin zufrieden', 'Oui, je suis satisfait', 'Sì, sono soddisfatto', 'Sim, estou satisfeito', '是的，我很满意'],
  'feedback.no': ['Not really', 'No mucho', 'Nicht wirklich', 'Pas vraiment', 'Non proprio', 'Não muito', '不太满意'],
  'feedback.noAria': ['No, I am not happy', 'No, no estoy satisfecho', 'Nein, ich bin nicht zufrieden', 'Non, je ne suis pas satisfait', 'No, non sono soddisfatto', 'Não, não estou satisfeito', '不，我不太满意'],
  'feedback.placeholder': ['Share your feedback (optional)', 'Comparte tus comentarios (opcional)', 'Teile dein Feedback (optional)', 'Partagez votre avis (facultatif)', 'Condividi il tuo feedback (facoltativo)', 'Compartilhe seu feedback (opcional)', '分享你的反馈（可选）'],
  'feedback.inputAria': ['Feedback', 'Comentarios', 'Feedback', 'Avis', 'Feedback', 'Feedback', '反馈'],
  'feedback.send': ['Send', 'Enviar', 'Senden', 'Envoyer', 'Invia', 'Enviar', '发送'],
  'feedback.thanks': ['Thanks for helping improve FLUJO.', 'Gracias por ayudar a mejorar FLUJO.', 'Danke, dass du hilfst, FLUJO zu verbessern.', 'Merci de nous aider à améliorer FLUJO.', 'Grazie per averci aiutato a migliorare FLUJO.', 'Obrigado por ajudar a melhorar o FLUJO.', '感谢你帮助改进 FLUJO。'],
  'feedback.submitFailed': ['Could not submit feedback.', 'No se pudieron enviar los comentarios.', 'Feedback konnte nicht gesendet werden.', 'Impossible d’envoyer votre avis.', 'Impossibile inviare il feedback.', 'Não foi possível enviar o feedback.', '无法提交反馈。'],
  'feedback.unavailable': ['The feedback service is temporarily unavailable.', 'El servicio de comentarios no está disponible temporalmente.', 'Der Feedback-Dienst ist vorübergehend nicht verfügbar.', 'Le service d’avis est temporairement indisponible.', 'Il servizio di feedback non è temporaneamente disponibile.', 'O serviço de feedback está temporariamente indisponível.', '反馈服务暂时不可用。'],
  'feedback.openGitHub': ['Open on GitHub', 'Abrir en GitHub', 'Auf GitHub öffnen', 'Ouvrir sur GitHub', 'Apri su GitHub', 'Abrir no GitHub', '在 GitHub 上打开'],
  'feedback.githubFallback': ['You can send it through a pre-filled GitHub issue instead.', 'También puedes enviarlos mediante un reporte de GitHub ya preparado.', 'Du kannst es stattdessen über ein vorausgefülltes GitHub-Ticket senden.', 'Vous pouvez l’envoyer à la place via un ticket GitHub prérempli.', 'Puoi inviarlo tramite una segnalazione GitHub precompilata.', 'Você pode enviar por uma issue do GitHub já preenchida.', '你也可以改用预先填写的 GitHub Issue 发送。'],
  ...globalMessageRows,
  ...sharedMessageRows,
  ...settingsMessageRows,
  ...systemKeyMessageRows,
  ...usageMessageRows,
  ...modelsMessageRows,
  ...automationsMessageRows,
  ...automationFormMessageRows,
  ...automationPageMessageRows,
  ...automationWordsMessageRows,
  ...packagesMessageRows,
  ...mcpMessageRows,
  ...mcpBundleMessageRows,
  ...flowMessageRows,
  ...chatMessageRows,
  ...approvalMessageRows,
  ...flujoToolMessageRows,
  ...chatBoxMessageRows,
  ...chatCardMessageRows,
  ...chatDetailsMessageRows,
  ...filesMessageRows,
  ...chatListMessageRows,
  ...chatMeetingMessageRows,
  ...chatPageMessageRows,
  ...chatSetupMessageRows,
  ...aiModelsMessageRows,
  ...appsMessageRows,
  ...appsAddMessageRows,
  ...valuesMessageRows,
  ...bringInMessageRows,
  ...chatSlashMessageRows,
  ...helpMessageRows,
  ...newVersionMessageRows,
  ...settingsPageMessageRows,
  ...settingsStartMessageRows,
  ...settingsWordsMessageRows,
  ...ultrateamMessageRows,
  ...ultrateamTaskMessageRows,
  ...docsMessageRows,
  ...validationMessageRows,
  ...ticketsMessageRows,
  ...trashMessageRows,
  ...goneMessageRows,
  ...agentBuildMessageRows,
  ...agentEditMessageRows,
  ...agentsMessageRows,
  ...agentPageMessageRows,
  ...agentMemoryMessageRows,
  ...agentSetupMessageRows,
  ...personasMessageRows,
  ...rolesMessageRows,
  ...harnessMessageRows,
  ...peopleMessageRows,
  ...userAccountsMessageRows,
  ...tourMessageRows,
  ...worldMessageRows,
  ...frameMessageRows,
  ...workspaceMessageRows,
  ...fleetMessageRows,
  ...fleetProblemMessageRows,
  ...fleetReachMessageRows,
  ...phoneMessageRows,
  ...startMessageRows,
  ...dataFolderMessageRows,
  ...fleetIntroductionMessageRows,
  ...machineChangeMessageRows,
  ...fleetInStepMessageRows,
  ...machinesMessageRows,
} satisfies Record<string, MessageRow>;

export type TranslationKey = keyof typeof messageRows;
export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
export type PluralTranslationKey = {
  [Key in TranslationKey]: Key extends `${infer Base}.${PluralCategory}` ? Base : never;
}[TranslationKey];

/** Over the words of all languages at once, so only the server and the tests take them from here. A page has `useI18n()`. */
export const { translate, translatePlural } = createTranslate((locale, key) =>
  (messageRows as Partial<Record<string, MessageRow>>)[key]?.[PLACE_IN_ROW[locale]]);

export const wordsIn = (locale: SupportedLocale): Record<string, string> =>
  Object.fromEntries(Object.entries(messageRows).map(([key, row]) => [key, row[PLACE_IN_ROW[locale]]]));
