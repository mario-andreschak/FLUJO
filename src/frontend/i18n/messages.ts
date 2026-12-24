import type { SupportedLocale } from './locales';
import { globalMessageRows } from './catalogs/global';
import { sharedMessageRows } from './catalogs/shared';
import { settingsMessageRows } from './catalogs/settings';
import { systemKeyMessageRows } from './catalogs/systemKey';
import { statisticsMessageRows } from './catalogs/statistics';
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
import { chatBoxMessageRows } from './catalogs/chatBox';
import { chatCardMessageRows } from './catalogs/chatCards';
import { chatListMessageRows } from './catalogs/chatList';
import { chatSetupMessageRows } from './catalogs/chatSetup';
import { aiModelsMessageRows } from './catalogs/aiModels';
import { chatSlashMessageRows } from './catalogs/chatSlash';
import { ultrateamMessageRows } from './catalogs/ultrateam';
import { docsMessageRows } from './catalogs/docs';
import { validationMessageRows } from './catalogs/validation';
import { ticketsMessageRows } from './catalogs/tickets';
import { trashMessageRows } from './catalogs/trash';
import { meetingsMessageRows } from './catalogs/meetings';
import { agentMemoryMessageRows, agentPageMessageRows, agentSetupMessageRows } from './catalogs/agentPage';
import { personasMessageRows } from './catalogs/personas';
import { rolesMessageRows } from './catalogs/roles';
import { harnessMessageRows } from './catalogs/harness';
import { projectsMessageRows } from './catalogs/projects';
import { userAccountsMessageRows } from './catalogs/userAccounts';
import { tourMessageRows } from './catalogs/tour';
import { worldMessageRows } from './catalogs/world';
import { askFlujoMessageRows } from './catalogs/askFlujo';
import { frameMessageRows } from './catalogs/frame';
import { fleetMessageRows } from './catalogs/fleet';
import { fleetProblemMessageRows } from './catalogs/fleetProblems';
import { fleetIntroductionMessageRows } from './catalogs/fleetIntroductions';
import { fleetInStepMessageRows } from './catalogs/fleetInStep';
import { machineChangeMessageRows } from './catalogs/machineChanges';
import { fleetReachMessageRows } from './catalogs/fleetReach';
import type { MessageRow } from './schema';

/**
 * Message order is English, Spanish, German, French, Italian, Portuguese,
 * Simplified Chinese. Keeping each translation beside its source makes missing
 * locale entries impossible and keeps copy reviews pleasantly mechanical.
 */
const messageRows = {
  'common.settings': ['Settings', 'Configuración', 'Einstellungen', 'Paramètres', 'Impostazioni', 'Configurações', '设置'],
  'common.cancel': ['Cancel', 'Cancelar', 'Abbrechen', 'Annuler', 'Annulla', 'Cancelar', '取消'],
  'shell.skipToContent': ['Skip to content', 'Saltar al contenido', 'Zum Inhalt springen', 'Aller au contenu', 'Vai al contenuto', 'Ir para o conteúdo', '跳到内容'],
  'shell.loading.preparing': ['Preparing your workspace', 'Preparando tu espacio de trabajo', 'Arbeitsbereich wird vorbereitet', 'Préparation de votre espace de travail', 'Preparazione dello spazio di lavoro', 'Preparando seu espaço de trabalho', '正在准备工作区'],
  'shell.loading.theme': ['Lighting up FLUJO', 'Iluminando FLUJO', 'FLUJO wird beleuchtet', 'Mise en lumière de FLUJO', 'Illuminazione di FLUJO', 'Iluminando o FLUJO', '正在点亮 FLUJO'],
  'shell.loading.workspace': ['Opening your workspace', 'Abriendo tu espacio de trabajo', 'Arbeitsbereich wird geöffnet', 'Ouverture de votre espace de travail', 'Apertura dello spazio di lavoro', 'Abrindo seu espaço de trabalho', '正在打开工作区'],
  'shell.loading.navigation': ['Loading navigation', 'Cargando navegación', 'Navigation wird geladen', 'Chargement de la navigation', 'Caricamento della navigazione', 'Carregando a navegação', '正在加载导航'],
  'shell.bootstrap.noAnswer': ['FLUJO did not answer for a minute. Check that it is still running, then retry.', 'FLUJO no respondió durante un minuto. Comprueba que sigue en marcha y vuelve a intentarlo.', 'FLUJO hat eine Minute lang nicht geantwortet. Prüfe, ob es noch läuft, und versuche es dann erneut.', 'FLUJO n’a pas répondu pendant une minute. Vérifiez qu’il fonctionne toujours, puis réessayez.', 'FLUJO non ha risposto per un minuto. Controlla che sia ancora in esecuzione, poi riprova.', 'O FLUJO não respondeu por um minuto. Verifique se ele ainda está em execução e tente novamente.', 'FLUJO 已有一分钟没有响应。请确认它仍在运行，然后重试。'],
  'shell.bootstrap.storage': ['FLUJO cannot open its workspace folders yet. It keeps trying by itself, so retry in a minute. If this stays, check the FLUJO server log.', 'FLUJO todavía no puede abrir las carpetas de su espacio de trabajo. Lo sigue intentando por sí solo, así que vuelve a intentarlo en un minuto. Si esto continúa, revisa el registro del servidor de FLUJO.', 'FLUJO kann seine Arbeitsbereich-Ordner noch nicht öffnen. Es versucht es selbst weiter, also versuche es in einer Minute erneut. Wenn das so bleibt, sieh im Serverprotokoll von FLUJO nach.', 'FLUJO ne peut pas encore ouvrir les dossiers de son espace de travail. Il continue d’essayer tout seul : réessayez dans une minute. Si cela persiste, consultez le journal du serveur FLUJO.', 'FLUJO non riesce ancora ad aprire le cartelle dello spazio di lavoro. Continua a provare da solo, quindi riprova tra un minuto. Se il problema persiste, controlla il log del server di FLUJO.', 'O FLUJO ainda não consegue abrir as pastas do espaço de trabalho. Ele continua tentando sozinho, então tente novamente em um minuto. Se continuar assim, verifique o log do servidor do FLUJO.', 'FLUJO 暂时无法打开其工作区文件夹。它会自动继续尝试，请一分钟后重试。如果问题持续，请查看 FLUJO 服务器日志。'],
  'shell.bootstrap.slow': ['FLUJO is taking longer than usual to answer. Still trying…', 'FLUJO está tardando más de lo habitual en responder. Seguimos intentándolo…', 'FLUJO braucht länger als sonst für eine Antwort. Wir versuchen es weiter…', 'FLUJO met plus de temps que d’habitude à répondre. Nouvel essai en cours…', 'FLUJO sta impiegando più del solito a rispondere. Continuiamo a provare…', 'O FLUJO está demorando mais que o normal para responder. Ainda tentando…', 'FLUJO 的响应时间比平时长，仍在重试…'],
  'shell.bootstrap.migrating': ['Verifying and migrating workspace data. Your files are safe; the first upgrade can take a while.', 'Verificando y migrando los datos del espacio de trabajo. Tus archivos están a salvo; la primera actualización puede tardar un poco.', 'Arbeitsbereichsdaten werden geprüft und übertragen. Deine Dateien sind sicher; die erste Aktualisierung kann eine Weile dauern.', 'Vérification et migration des données de l’espace de travail. Vos fichiers sont en sécurité ; la première mise à niveau peut prendre un moment.', 'Verifica e migrazione dei dati dello spazio di lavoro. I tuoi file sono al sicuro; il primo aggiornamento può richiedere un po’ di tempo.', 'Verificando e migrando os dados do espaço de trabalho. Seus arquivos estão seguros; a primeira atualização pode demorar um pouco.', '正在验证并迁移工作区数据。你的文件是安全的；首次升级可能需要一些时间。'],
  'shell.bootstrap.ownerSignIn': ['Sign in as the owner to open this workspace.', 'Inicia sesión como propietario para abrir este espacio de trabajo.', 'Melde dich als Eigentümer an, um diesen Arbeitsbereich zu öffnen.', 'Connectez-vous en tant que propriétaire pour ouvrir cet espace de travail.', 'Accedi come proprietario per aprire questo spazio di lavoro.', 'Entre como proprietário para abrir este espaço de trabalho.', '请以所有者身份登录以打开此工作区。'],
  'shell.bootstrap.accountSignIn': ['Sign in to open FLUJO.', 'Inicia sesión para abrir FLUJO.', 'Melde dich an, um FLUJO zu öffnen.', 'Connectez-vous pour ouvrir FLUJO.', 'Accedi per aprire FLUJO.', 'Entre para abrir o FLUJO.', '登录以打开 FLUJO。'],
  'shell.bootstrap.ownerSignInLink': ['Owner sign in', 'Inicio de sesión del propietario', 'Anmeldung für Eigentümer', 'Connexion du propriétaire', 'Accesso del proprietario', 'Acesso do proprietário', '所有者登录'],
  'shell.bootstrap.signInLink': ['Sign in', 'Iniciar sesión', 'Anmelden', 'Se connecter', 'Accedi', 'Entrar', '登录'],
  'shell.bootstrap.noWorkspace': ['You do not have a workspace yet. Ask an admin to give you one.', 'Todavía no tienes un espacio de trabajo. Pide a un administrador que te dé uno.', 'Du hast noch keinen Arbeitsbereich. Bitte jemanden mit Admin-Rechten, dir einen zu geben.', 'Vous n’avez pas encore d’espace de travail. Demandez-en un à un administrateur.', 'Non hai ancora uno spazio di lavoro. Chiedine uno a un amministratore.', 'Você ainda não tem um espaço de trabalho. Peça um a um administrador.', '你还没有工作区。请让管理员为你分配一个。'],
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
  'nav.aiSetup': ['AI models', 'Modelos de IA', 'KI-Modelle', 'Modèles d’IA', 'Modelli di IA', 'Modelos de IA', 'AI 模型'],
  'nav.connectedApps': ['Connected Apps', 'Aplicaciones conectadas', 'Verbundene Apps', 'Applications connectées', 'App collegate', 'Aplicativos conectados', '已连接应用'],
  'nav.agents': ['Agents', 'Agentes', 'Agenten', 'Agents', 'Agenti', 'Agentes', '智能体'],
  'nav.talk': ['Chats', 'Chats', 'Chats', 'Discussions', 'Chat', 'Chats', '对话'],
  'nav.more': ['More', 'Más', 'Mehr', 'Plus', 'Altro', 'Mais', '更多'],
  'nav.automations': ['Automations', 'Automatizaciones', 'Automationen', 'Automatisations', 'Automazioni', 'Automações', '自动化'],
  'nav.packages': ['Packages', 'Paquetes', 'Pakete', 'Paquets', 'Pacchetti', 'Pacotes', '软件包'],
  'nav.activity': ['Activity', 'Actividad', 'Aktivität', 'Activité', 'Attività', 'Atividade', '活动'],
  'nav.chainChat': ['Chain Chat', 'Chat en cadena', 'Ketten-Chat', 'Chat en chaîne', 'Chat a catena', 'Chat em cadeia', '对话链'],
  'nav.help': ['Help', 'Ayuda', 'Hilfe', 'Aide', 'Aiuto', 'Ajuda', '帮助'],
  'whereUsed.modelUsedBy': ['Used by {count}', 'Usado por {count}', 'Verwendet von {count}', 'Utilisé par {count}', 'Usato da {count}', 'Usado por {count}', '被 {count} 处使用'],
  'whereUsed.modelUnused': ['Not used yet', 'Aún sin usar', 'Noch nicht verwendet', 'Pas encore utilisé', 'Non ancora usato', 'Ainda não usado', '尚未使用'],
  'whereUsed.subflowUsedBy': ['Subflow of {count}', 'Subflujo de {count}', 'Subflow von {count}', 'Sous-flux de {count}', 'Subflow di {count}', 'Subfluxo de {count}', '被 {count} 个调用为子流程'],
  'whereUsed.subflowUnused': ['Not used as a subflow', 'No se usa como subflujo', 'Nicht als Subflow verwendet', 'Pas utilisé comme sous-flux', 'Non usato come subflow', 'Não usado como subfluxo', '未被用作子流程'],
  'whereUsed.policy': ['Fallback policy', 'Política de respaldo', 'Fallback-Richtlinie', 'Politique de repli', 'Criterio di fallback', 'Política de fallback', '回退策略'],
  'nav.experimental': ['Experimental', 'Experimental', 'Experimentell', 'Expérimental', 'Sperimentale', 'Experimental', '实验性'],
  'nav.helpApi': ['API reference', 'Referencia de la API', 'API-Referenz', 'Référence de l’API', 'Riferimento API', 'Referência da API', 'API 参考'],
  'nav.helpTutorials': ['Tutorials', 'Tutoriales', 'Tutorials', 'Tutoriels', 'Tutorial', 'Tutoriais', '教程'],
  'nav.helpPages': ['FLUJO help', 'Ayuda de FLUJO', 'FLUJO-Hilfe', 'Aide FLUJO', 'Guida di FLUJO', 'Ajuda do FLUJO', 'FLUJO 帮助'],
  'nav.settings': ['Settings', 'Configuración', 'Einstellungen', 'Paramètres', 'Impostazioni', 'Configurações', '设置'],
  'nav.tagline': ['Private AI, made simple', 'IA privada, sin complicaciones', 'Private KI, ganz einfach', 'L’IA privée, en toute simplicité', 'IA privata, resa semplice', 'IA privada, de forma simples', '私有 AI，简单易用'],
  'nav.privateWorkspace': ['Private workspace on this device', 'Espacio privado en este dispositivo', 'Privater Arbeitsbereich auf diesem Gerät', 'Espace privé sur cet appareil', 'Spazio privato su questo dispositivo', 'Espaço privado neste dispositivo', '此设备上的私有工作区'],
  'nav.primaryAria': ['Primary navigation', 'Navegación principal', 'Hauptnavigation', 'Navigation principale', 'Navigazione principale', 'Navegação principal', '主导航'],
  'nav.openMenu': ['Open navigation menu', 'Abrir menú de navegación', 'Navigationsmenü öffnen', 'Ouvrir le menu de navigation', 'Apri il menu di navigazione', 'Abrir menu de navegação', '打开导航菜单'],
  'nav.closeMenu': ['Close navigation menu', 'Cerrar menú de navegación', 'Navigationsmenü schließen', 'Fermer le menu de navigation', 'Chiudi il menu di navigazione', 'Fechar menu de navegação', '关闭导航菜单'],
  'nav.homeAria': ['FLUJO home', 'Inicio de FLUJO', 'FLUJO-Startseite', 'Accueil FLUJO', 'Home di FLUJO', 'Início do FLUJO', 'FLUJO 首页'],
  'nav.copyChatLink': ['Copy link to this chat', 'Copiar enlace a este chat', 'Link zu diesem Chat kopieren', 'Copier le lien de cette conversation', 'Copia il link a questa chat', 'Copiar link desta conversa', '复制此聊天的链接'],
  'nav.workspaces': ['Workspaces', 'Espacios de trabajo', 'Arbeitsbereiche', 'Espaces de travail', 'Spazi di lavoro', 'Espaços de trabalho', '工作区'],
  'nav.workspaceSelected': ['Current workspace: {workspace}', 'Espacio de trabajo actual: {workspace}', 'Aktueller Arbeitsbereich: {workspace}', 'Espace de travail actuel : {workspace}', 'Spazio di lavoro corrente: {workspace}', 'Espaço de trabalho atual: {workspace}', '当前工作区：{workspace}'],
  'nav.workspaces.current': ['Current', 'Actual', 'Aktuell', 'Actuel', 'Corrente', 'Atual', '当前'],
  'nav.workspaces.main': ['Main workspace', 'Espacio principal', 'Hauptbereich', 'Espace principal', 'Spazio principale', 'Espaço principal', '主工作区'],
  'nav.workspaces.default': ['Default workspace', 'Espacio predeterminado', 'Standardarbeitsbereich', 'Espace par défaut', 'Spazio predefinito', 'Espaço padrão', '默认工作区'],
  'nav.workspaces.create': ['Create workspace', 'Crear espacio', 'Arbeitsbereich erstellen', 'Créer un espace', 'Crea spazio', 'Criar espaço', '创建工作区'],
  'nav.workspaces.edit': ['Edit {workspace}', 'Editar {workspace}', '{workspace} bearbeiten', 'Modifier {workspace}', 'Modifica {workspace}', 'Editar {workspace}', '编辑 {workspace}'],
  'nav.workspaces.delete': ['Delete {workspace}', 'Eliminar {workspace}', '{workspace} löschen', 'Supprimer {workspace}', 'Elimina {workspace}', 'Excluir {workspace}', '删除 {workspace}'],
  'nav.workspaces.name': ['Workspace name', 'Nombre del espacio', 'Name des Arbeitsbereichs', 'Nom de l’espace', 'Nome dello spazio', 'Nome do espaço', '工作区名称'],
  'nav.workspaces.nameHelp': ['You can change it any time. Two workspaces may have the same name.', 'Puedes cambiarlo cuando quieras. Dos espacios pueden tener el mismo nombre.', 'Du kannst ihn jederzeit ändern. Zwei Arbeitsbereiche dürfen gleich heißen.', 'Vous pouvez le changer à tout moment. Deux espaces peuvent porter le même nom.', 'Puoi cambiarlo in qualsiasi momento. Due spazi possono avere lo stesso nome.', 'Você pode mudá-lo quando quiser. Dois espaços podem ter o mesmo nome.', '可以随时更改。两个工作区可以同名。'],
  'nav.workspaces.createTitle': ['Create workspace', 'Crear espacio de trabajo', 'Arbeitsbereich erstellen', 'Créer un espace de travail', 'Crea spazio di lavoro', 'Criar espaço de trabalho', '创建工作区'],
  'nav.workspaces.editTitle': ['Edit workspace', 'Editar espacio de trabajo', 'Arbeitsbereich bearbeiten', 'Modifier l’espace de travail', 'Modifica spazio di lavoro', 'Editar espaço de trabalho', '编辑工作区'],
  'nav.workspaces.folders': ['Projects', 'Proyectos', 'Projekte', 'Projets', 'Progetti', 'Projetos', '项目'],
  'nav.workspaces.foldersHelp': ['Folders your agents work in, anywhere on disk. Settings → Folder access decides whether tools are limited to them.', 'Carpetas en las que trabajan tus agentes, en cualquier lugar del disco. Ajustes → Acceso a carpetas decide si las herramientas quedan limitadas a ellas.', 'Ordner, in denen deine Agenten arbeiten, beliebig auf der Festplatte. Einstellungen → Ordnerzugriff legt fest, ob Tools auf sie beschränkt sind.', 'Dossiers où travaillent vos agents, n’importe où sur le disque. Paramètres → Accès aux dossiers décide si les outils y sont limités.', 'Cartelle in cui lavorano i tuoi agenti, ovunque sul disco. Impostazioni → Accesso alle cartelle decide se gli strumenti sono limitati a esse.', 'Pastas onde seus agentes trabalham, em qualquer lugar do disco. Configurações → Acesso a pastas decide se as ferramentas ficam limitadas a elas.', '智能体工作的文件夹，可位于磁盘任意位置。设置 → 文件夹访问决定工具是否仅限于这些文件夹。'],
  'nav.workspaces.addFolder': ['Add folder', 'Añadir carpeta', 'Ordner hinzufügen', 'Ajouter un dossier', 'Aggiungi cartella', 'Adicionar pasta', '添加文件夹'],
  'nav.workspaces.removeFolder': ['Remove folder', 'Quitar carpeta', 'Ordner entfernen', 'Retirer le dossier', 'Rimuovi cartella', 'Remover pasta', '移除文件夹'],
  'nav.workspaces.primaryFolder': ['New conversations', 'Conversaciones nuevas', 'Neue Unterhaltungen', 'Nouvelles conversations', 'Nuove conversazioni', 'Novas conversas', '新对话'],
  'nav.workspaces.chooseFolder': ['Choose workspace folder', 'Elegir carpeta del espacio', 'Arbeitsbereichsordner auswählen', 'Choisir un dossier de l’espace', 'Scegli cartella dello spazio', 'Escolher pasta do espaço', '选择工作区文件夹'],
  'nav.workspaces.deleteTitle': ['Delete workspace?', '¿Eliminar espacio de trabajo?', 'Arbeitsbereich löschen?', 'Supprimer l’espace de travail ?', 'Eliminare lo spazio di lavoro?', 'Excluir espaço de trabalho?', '删除工作区？'],
  'nav.workspaces.deleteBody': ['This permanently deletes “{workspace}” and all of its agents, chats, files, and settings.', 'Esto elimina permanentemente «{workspace}» y todos sus agentes, chats, archivos y configuraciones.', 'Dadurch werden „{workspace}“ und alle zugehörigen Agenten, Chats, Dateien und Einstellungen dauerhaft gelöscht.', 'Cette action supprime définitivement « {workspace} » ainsi que tous ses agents, discussions, fichiers et paramètres.', 'Questa azione elimina definitivamente “{workspace}” e tutti i relativi agenti, chat, file e impostazioni.', 'Isso exclui permanentemente “{workspace}” e todos os seus agentes, chats, arquivos e configurações.', '这将永久删除“{workspace}”及其中的所有智能体、聊天、文件和设置。'],
  'nav.workspaces.createAction': ['Create', 'Crear', 'Erstellen', 'Créer', 'Crea', 'Criar', '创建'],
  'nav.workspaces.saveAction': ['Save', 'Guardar', 'Speichern', 'Enregistrer', 'Salva', 'Salvar', '保存'],
  'nav.workspaces.deleteAction': ['Delete workspace', 'Eliminar espacio', 'Arbeitsbereich löschen', 'Supprimer l’espace', 'Elimina spazio', 'Excluir espaço', '删除工作区'],
  'nav.groupSections': ['{group} sections', 'Secciones de {group}', 'Bereiche von {group}', 'Sections de {group}', 'Sezioni di {group}', 'Seções de {group}', '{group}分区'],
  'nav.quickActions': ['Quick actions', 'Acciones rápidas', 'Schnellaktionen', 'Actions rapides', 'Azioni rapide', 'Ações rápidas', '快捷操作'],
  'nav.quickActions.newChat': ['New conversation', 'Nueva conversación', 'Neue Unterhaltung', 'Nouvelle conversation', 'Nuova conversazione', 'Nova conversa', '新对话'],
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
  'nav.quickActions.noTools': ['No linked tools', 'Sin herramientas vinculadas', 'Keine verknüpften Tools', 'Aucun outil lié', 'Nessuno strumento collegato', 'Sem ferramentas vinculadas', '无关联工具'],
  'nav.lightMode': ['Switch to light mode', 'Cambiar al modo claro', 'Zum hellen Modus wechseln', 'Passer au mode clair', 'Passa alla modalità chiara', 'Mudar para o modo claro', '切换到浅色模式'],
  'nav.darkMode': ['Switch to dark mode', 'Cambiar al modo oscuro', 'Zum dunklen Modus wechseln', 'Passer au mode sombre', 'Passa alla modalità scura', 'Mudar para o modo escuro', '切换到深色模式'],
  'language.menu': ['Change language', 'Cambiar idioma', 'Sprache ändern', 'Changer de langue', 'Cambia lingua', 'Alterar idioma', '更改语言'],
  'language.title': ['Language', 'Idioma', 'Sprache', 'Langue', 'Lingua', 'Idioma', '语言'],
  'language.description': ['Choose the language used by FLUJO’s interface.', 'Elige el idioma de la interfaz de FLUJO.', 'Wähle die Sprache der FLUJO-Oberfläche.', 'Choisissez la langue de l’interface FLUJO.', 'Scegli la lingua dell’interfaccia di FLUJO.', 'Escolha o idioma da interface do FLUJO.', '选择 FLUJO 界面所使用的语言。'],
  'language.help': ['The setting is saved on this device and takes effect immediately.', 'La opción se guarda en este dispositivo y se aplica de inmediato.', 'Die Einstellung wird auf diesem Gerät gespeichert und sofort angewendet.', 'Ce choix est enregistré sur cet appareil et appliqué immédiatement.', 'La scelta viene salvata su questo dispositivo e applicata subito.', 'A opção é salva neste dispositivo e aplicada imediatamente.', '此设置会保存在本设备上并立即生效。'],
  'language.current': ['Current language', 'Idioma actual', 'Aktuelle Sprache', 'Langue actuelle', 'Lingua attuale', 'Idioma atual', '当前语言'],
  'settings.controls': ['Workspace controls', 'Controles del espacio de trabajo', 'Arbeitsbereich-Steuerung', 'Commandes de l’espace de travail', 'Controlli dello spazio di lavoro', 'Controles do espaço de trabalho', '工作区控制'],
  'settings.title': ['Settings', 'Configuración', 'Einstellungen', 'Paramètres', 'Impostazioni', 'Configurações', '设置'],
  'settings.intro': ['Shape FLUJO around the way you work. Everyday choices come first; technical settings wait under Advanced.', 'Adapta FLUJO a tu forma de trabajar. Lo de uso diario va primero; la configuración técnica está en Avanzado.', 'Passe FLUJO an deine Arbeitsweise an. Alltägliches steht oben, technische Einstellungen findest du unter Erweitert.', 'Adaptez FLUJO à votre façon de travailler. Les choix du quotidien d’abord ; les paramètres techniques se trouvent sous Avancé.', 'Adatta FLUJO al tuo modo di lavorare. Prima le scelte di uso quotidiano; le impostazioni tecniche sono in Avanzate.', 'Adapte o FLUJO à sua forma de trabalhar. O que você usa no dia a dia vem primeiro; as configurações técnicas ficam em Avançado.', '让 FLUJO 适应你的工作方式。日常选项排在前面，技术设置放在“高级”中。'],
  'settings.sectionLabel': ['Settings section', 'Sección de configuración', 'Einstellungsbereich', 'Section des paramètres', 'Sezione impostazioni', 'Seção de configurações', '设置分区'],
  'settings.sectionsAria': ['Settings sections', 'Secciones de configuración', 'Einstellungsbereiche', 'Sections des paramètres', 'Sezioni delle impostazioni', 'Seções de configurações', '设置分区'],
  'settings.category.everyday': ['Everyday', 'Uso diario', 'Alltag', 'Au quotidien', 'Uso quotidiano', 'Dia a dia', '日常'],
  'settings.category.everydayDescription': ['Language, look, voice, updates and backups', 'Idioma, apariencia, voz, actualizaciones y copias', 'Sprache, Darstellung, Stimme, Updates und Sicherungen', 'Langue, apparence, voix, mises à jour et sauvegardes', 'Lingua, aspetto, voce, aggiornamenti e backup', 'Idioma, aparência, voz, atualizações e backups', '语言、外观、语音、更新和备份'],
  'settings.category.safety': ['Privacy and safety', 'Privacidad y seguridad', 'Datenschutz und Sicherheit', 'Confidentialité et sécurité', 'Privacy e sicurezza', 'Privacidade e segurança', '隐私与安全'],
  'settings.category.safetyDescription': ['Your password, who can sign in and who can reach FLUJO', 'Tu contraseña, quién puede iniciar sesión y quién puede acceder a FLUJO', 'Dein Passwort, wer sich anmelden kann und wer FLUJO erreicht', 'Votre mot de passe, qui peut se connecter et qui peut accéder à FLUJO', 'La tua password, chi può accedere e chi può raggiungere FLUJO', 'Sua senha, quem pode entrar e quem pode acessar o FLUJO', '你的密码、谁可以登录以及谁可以访问 FLUJO'],
  'settings.category.advanced': ['Advanced', 'Avanzado', 'Erweitert', 'Avancé', 'Avanzate', 'Avançado', '高级'],
  'settings.category.advancedDescription': ['Technical settings most people never need', 'Configuración técnica que la mayoría nunca necesita', 'Technische Einstellungen, die die meisten nie brauchen', 'Paramètres techniques dont la plupart des gens n’ont jamais besoin', 'Impostazioni tecniche che quasi nessuno usa', 'Configurações técnicas de que a maioria nunca precisa', '大多数人用不到的技术设置'],
  'settings.section.globalEnv': ['Global variables', 'Variables globales', 'Globale Variablen', 'Variables globales', 'Variabili globali', 'Variáveis globais', '全局变量'],
  'settings.section.globalEnvDescription': ['Manage shared values and secrets used by your connected services.', 'Administra valores compartidos y secretos usados por tus servicios conectados.', 'Verwalte gemeinsame Werte und Geheimnisse für verbundene Dienste.', 'Gérez les valeurs partagées et les secrets utilisés par vos services connectés.', 'Gestisci valori condivisi e segreti usati dai servizi collegati.', 'Gerencie valores compartilhados e segredos usados pelos serviços conectados.', '管理已连接服务使用的共享值和密钥。'],
  'settings.section.encryption': ['Encryption', 'Cifrado', 'Verschlüsselung', 'Chiffrement', 'Crittografia', 'Criptografia', '加密'],
  'settings.section.encryptionDescription': ['Control how credentials and other sensitive local data are protected.', 'Controla cómo se protegen las credenciales y otros datos locales sensibles.', 'Lege fest, wie Zugangsdaten und andere sensible lokale Daten geschützt werden.', 'Contrôlez la protection des identifiants et autres données locales sensibles.', 'Controlla come vengono protette le credenziali e gli altri dati locali sensibili.', 'Controle como credenciais e outros dados locais sensíveis são protegidos.', '控制凭据和其他敏感本地数据的保护方式。'],
  'settings.section.backup': ['Storage and backup', 'Almacenamiento y copias', 'Speicherplatz & Sicherung', 'Stockage et sauvegarde', 'Archiviazione e backup', 'Armazenamento e backup', '存储与备份'],
  'settings.section.backupDescription': ['See what uses the disk, tidy up, and save or restore your setup.', 'Mira qué ocupa el disco, ordena y guarda o restaura tu configuración.', 'Sieh, was die Festplatte belegt, räume auf und sichere deine Einrichtung oder stelle sie wieder her.', 'Voyez ce qui occupe le disque, faites le ménage et sauvegardez ou restaurez votre configuration.', 'Guarda cosa occupa il disco, riordina e salva o ripristina la configurazione.', 'Veja o que ocupa o disco, limpe e salve ou restaure sua configuração.', '查看磁盘占用、进行清理，并保存或恢复你的配置。'],
  'settings.section.theme': ['Appearance', 'Apariencia', 'Darstellung', 'Apparence', 'Aspetto', 'Aparência', '外观'],
  'settings.section.themeDescription': ['Choose the visual mode that makes FLUJO most comfortable to use.', 'Elige el modo visual que te resulte más cómodo para usar FLUJO.', 'Wähle die Darstellung, mit der FLUJO für dich am angenehmsten ist.', 'Choisissez le mode visuel qui rend FLUJO le plus agréable à utiliser.', 'Scegli la modalità visiva che rende FLUJO più comodo da usare.', 'Escolha o modo visual que torna o FLUJO mais confortável para você.', '选择让 FLUJO 使用起来最舒适的视觉模式。'],
  'settings.section.speech': ['Speech recognition', 'Reconocimiento de voz', 'Spracherkennung', 'Reconnaissance vocale', 'Riconoscimento vocale', 'Reconhecimento de voz', '语音识别'],
  'settings.section.speechDescription': ['Configure voice input and browser speech-recognition preferences.', 'Configura la entrada de voz y las preferencias de reconocimiento del navegador.', 'Konfiguriere Spracheingabe und Browser-Spracherkennung.', 'Configurez la saisie vocale et la reconnaissance vocale du navigateur.', 'Configura l’input vocale e il riconoscimento del browser.', 'Configure a entrada de voz e o reconhecimento de fala do navegador.', '配置语音输入和浏览器语音识别偏好。'],
  'settings.section.chatFiles': ["Chat files", "Archivos del chat", "Dateien im Chat", "Fichiers du chat", "File della chat", "Arquivos do chat", "聊天文件"],
  'settings.section.chatFilesDescription': ["How much of a long text goes with a message.", "Cuánto de un texto largo va con un mensaje.", "Wie viel von einem langen Text mit einer Nachricht mitgeht.", "Quelle part d’un long texte part avec un message.", "Quanto di un testo lungo va con un messaggio.", "Quanto de um texto longo vai com uma mensagem.", "长文本中有多少内容随消息一起发送。"],
  'settings.chatFiles.intro': ["FLUJO takes files of any size: text, code, Office files, PDFs, pictures, sound, video, ZIP files and everything else. Only the free space on your disk counts.", "FLUJO acepta archivos de cualquier tamaño: texto, código, archivos de Office, PDF, imágenes, audio, vídeo, ZIP y todo lo demás. Solo cuenta el espacio libre en el disco.", "FLUJO nimmt Dateien jeder Größe: Text, Code, Office-Dateien, PDFs, Bilder, Ton, Video, ZIP-Dateien und alles andere. Nur der freie Platz auf deiner Festplatte zählt.", "FLUJO accepte des fichiers de toute taille : texte, code, fichiers Office, PDF, images, son, vidéo, ZIP et tout le reste. Seul compte l’espace libre sur votre disque.", "FLUJO accetta file di qualsiasi dimensione: testo, codice, file Office, PDF, immagini, audio, video, ZIP e tutto il resto. Conta solo lo spazio libero sul disco.", "O FLUJO aceita arquivos de qualquer tamanho: texto, código, arquivos do Office, PDFs, imagens, áudio, vídeo, ZIP e todo o resto. Só conta o espaço livre no disco.", "FLUJO 接受任意大小的文件：文本、代码、Office 文件、PDF、图片、音频、视频、ZIP 等。只受磁盘可用空间限制。"],
  'settings.chatFiles.defaultPlaceholder': ["Default", "Predeterminado", "Standard", "Par défaut", "Predefinito", "Padrão", "默认"],
  'settings.chatFiles.maxText': ["Characters of a long text that go with the message", "Caracteres de un texto largo que van con el mensaje", "Zeichen eines langen Textes, die mit der Nachricht mitgehen", "Caractères d’un long texte qui partent avec le message", "Caratteri di un testo lungo che vanno con il messaggio", "Caracteres de um texto longo que vão com a mensagem", "长文本随消息发送的字符数"],
  'settings.chatFiles.maxTextHelp': ["Empty: {value}, about a quarter as many words. The AI looks up the rest of a longer text itself.", "Vacío: {value}, aproximadamente una cuarta parte en palabras. La IA consulta por sí misma el resto de un texto más largo.", "Leer: {value}, etwa ein Viertel so viele Wörter. Den Rest eines längeren Textes schlägt die KI selbst nach.", "Vide : {value}, environ quatre fois moins de mots. L’IA consulte elle-même le reste d’un texte plus long.", "Vuoto: {value}, circa un quarto in parole. Il resto di un testo più lungo lo consulta l’IA da sola.", "Vazio: {value}, cerca de um quarto disso em palavras. A IA consulta sozinha o resto de um texto mais longo.", "留空：{value}，约为四分之一数量的单词。更长文本的其余部分由 AI 自行查阅。"],
  'settings.section.onboarding': ['Onboarding', 'Primeros pasos', 'Einführung', 'Prise en main', 'Introduzione', 'Primeiros passos', '入门引导'],
  'settings.section.onboardingDescription': ['Review the guided setup experience or launch the product tour again.', 'Revisa la configuración guiada o inicia de nuevo el recorrido del producto.', 'Sieh dir die Einführung an oder starte die Produkttour erneut.', 'Revoyez la configuration guidée ou relancez la visite du produit.', 'Rivedi la configurazione guidata o avvia di nuovo il tour del prodotto.', 'Reveja a configuração guiada ou inicie o tour do produto novamente.', '查看引导式设置体验，或重新启动产品导览。'],
  'settings.section.updates': ['Updates', 'Actualizaciones', 'Updates', 'Mises à jour', 'Aggiornamenti', 'Atualizações', '更新'],
  'settings.section.updatesDescription': ['Check your installed version and manage automatic update checks.', 'Comprueba la versión instalada y gestiona la búsqueda automática de actualizaciones.', 'Prüfe die installierte Version und verwalte automatische Update-Suchen.', 'Vérifiez la version installée et gérez la recherche automatique de mises à jour.', 'Controlla la versione installata e gestisci la ricerca automatica degli aggiornamenti.', 'Verifique a versão instalada e gerencie a busca automática por atualizações.', '检查已安装版本并管理自动更新检查。'],
  'settings.section.privacy': ['Privacy & usage', 'Privacidad y uso', 'Datenschutz & Nutzung', 'Confidentialité et utilisation', 'Privacy e utilizzo', 'Privacidade e uso', '隐私与使用情况'],
  'settings.section.modelAccess': ['Model access', 'Acceso a modelos', 'Modellzugriff', 'Accès aux modèles', 'Accesso ai modelli', 'Acesso a modelos', '模型访问'],
  'settings.section.modelAccessDescription': ['Decide whether people in this workspace can reach a model without an agent.', 'Decide si las personas de este espacio de trabajo pueden llegar a un modelo sin un agente.', 'Entscheide, ob Personen in diesem Arbeitsbereich ein Modell ohne Agenten erreichen können.', 'Décidez si les personnes de cet espace de travail peuvent atteindre un modèle sans agent.', 'Decidi se le persone in questo spazio di lavoro possono raggiungere un modello senza un agente.', 'Decida se as pessoas neste espaço de trabalho podem chegar a um modelo sem um agente.', '决定此工作区的用户是否可以不通过智能体访问模型。'],
  'settings.section.privacyDescription': ['Decide which anonymous usage signals this installation may share.', 'Decide qué señales anónimas de uso puede compartir esta instalación.', 'Entscheide, welche anonymen Nutzungssignale diese Installation teilen darf.', 'Décidez quels signaux d’utilisation anonymes cette installation peut partager.', 'Decidi quali dati anonimi sull’utilizzo può condividere questa installazione.', 'Decida quais sinais anônimos de uso esta instalação pode compartilhar.', '决定此安装可以分享哪些匿名使用信号。'],
  'settings.section.limits': ['Running and limits', 'Ejecución y límites', 'Ausführung und Grenzen', 'Exécution et limites', 'Esecuzione e limiti', 'Execução e limites', '运行与限制'],
  'settings.section.limitsDescription': ['When views of apps open, how large tool results may be, and saved copies of your files.', 'Cuándo se abren las vistas de las apps, el tamaño de los resultados de herramientas y las copias guardadas de tus archivos.', 'Wann Ansichten von Apps aufgehen, wie groß Werkzeugergebnisse sein dürfen und gespeicherte Kopien deiner Dateien.', 'Quand les vues des apps s’ouvrent, la taille des résultats d’outils et les copies enregistrées de vos fichiers.', 'Quando si aprono le viste delle app, quanto possono essere grandi i risultati degli strumenti e le copie salvate dei tuoi file.', 'Quando as visualizações dos apps abrem, o tamanho dos resultados de ferramentas e as cópias salvas dos seus arquivos.', '应用视图何时打开、工具结果可以有多大，以及文件的已保存副本。'],
  'home.updateNow': ['Update now', 'Actualizar ahora', 'Jetzt aktualisieren', 'Mettre à jour', 'Aggiorna ora', 'Atualizar agora', '立即更新'],
  'home.updating': ['Updating…', 'Actualizando…', 'Aktualisierung…', 'Mise à jour…', 'Aggiornamento…', 'Atualizando…', '正在更新…'],
  'home.updateProgress': ['Updating FLUJO and restarting — this page will reconnect automatically.', 'Actualizando y reiniciando FLUJO; esta página se reconectará automáticamente.', 'FLUJO wird aktualisiert und neu gestartet – diese Seite verbindet sich automatisch neu.', 'Mise à jour et redémarrage de FLUJO — cette page se reconnectera automatiquement.', 'Aggiornamento e riavvio di FLUJO: la pagina si riconnetterà automaticamente.', 'Atualizando e reiniciando o FLUJO — esta página se reconectará automaticamente.', '正在更新并重启 FLUJO，此页面将自动重新连接。'],
  'home.updateReady.one': ['A FLUJO update is ready (1 change).', 'Hay una actualización de FLUJO disponible (1 cambio).', 'Ein FLUJO-Update ist verfügbar (1 Änderung).', 'Une mise à jour de FLUJO est prête (1 modification).', 'È disponibile un aggiornamento di FLUJO (1 modifica).', 'Uma atualização do FLUJO está pronta (1 alteração).', 'FLUJO 更新已就绪（1 项更改）。'],
  'home.updateReady.other': ['A FLUJO update is ready ({count} changes).', 'Hay una actualización de FLUJO disponible ({count} cambios).', 'Ein FLUJO-Update ist verfügbar ({count} Änderungen).', 'Une mise à jour de FLUJO est prête ({count} modifications).', 'È disponibile un aggiornamento di FLUJO ({count} modifiche).', 'Uma atualização do FLUJO está pronta ({count} alterações).', 'FLUJO 更新已就绪（{count} 项更改）。'],
  'home.updateFailed': ['Update failed.', 'La actualización falló.', 'Aktualisierung fehlgeschlagen.', 'Échec de la mise à jour.', 'Aggiornamento non riuscito.', 'Falha na atualização.', '更新失败。'],
  'home.passwordRequired': ['Add a private password to protect your connected accounts in', 'Añade una contraseña privada para proteger tus cuentas conectadas en', 'Füge unter folgendem Punkt ein privates Passwort hinzu, um verbundene Konten zu schützen:', 'Ajoutez un mot de passe privé pour protéger vos comptes connectés dans', 'Aggiungi una password privata per proteggere gli account collegati in', 'Adicione uma senha privada para proteger suas contas conectadas em', '请在以下位置添加私有密码，以保护已连接的账户：'],
  "home.passwordOptional": ["Workspace files are stored on this device. Cloud AI and apps receive the requests you send. Protect stored credentials with a private password in","Los archivos del espacio se guardan en este dispositivo. La IA en la nube y las apps reciben las solicitudes que envías. Protege las credenciales guardadas con una contraseña privada en","Arbeitsbereichsdateien werden auf diesem Gerät gespeichert. Cloud-KI und Apps erhalten deine Anfragen. Schütze gespeicherte Zugangsdaten mit einem privaten Passwort unter","Les fichiers sont stockés sur cet appareil. L’IA cloud et les applications reçoivent vos requêtes. Protégez les identifiants stockés avec un mot de passe privé dans","I file vengono salvati su questo dispositivo. IA cloud e app ricevono le richieste inviate. Proteggi le credenziali salvate con una password privata in","Os arquivos ficam neste dispositivo. A IA na nuvem e os apps recebem suas solicitações. Proteja as credenciais salvas com uma senha privada em","工作区文件存储在此设备上。云端 AI 和应用会接收你发送的请求。请在以下位置设置私有密码以保护已存储的凭据："],
  'home.heading': ['Set up once. Then just use it.', 'Configúralo una vez. Después, solo úsalo.', 'Einmal einrichten. Danach einfach nutzen.', 'Configurez une fois. Puis utilisez-le.', 'Configuralo una volta. Poi usalo.', 'Configure uma vez. Depois, é só usar.', '设置一次，之后即可使用。'],
  'home.intro': ['Follow these three steps in order. FLUJO keeps technical details available without putting them in your way.', 'Sigue estos tres pasos en orden. FLUJO mantiene los detalles técnicos disponibles sin estorbarte.', 'Folge diesen drei Schritten. FLUJO hält technische Details bereit, ohne dich aufzuhalten.', 'Suivez ces trois étapes dans l’ordre. FLUJO garde les détails techniques accessibles sans vous encombrer.', 'Segui questi tre passaggi in ordine. FLUJO mantiene i dettagli tecnici disponibili senza intralciarti.', 'Siga estas três etapas em ordem. O FLUJO mantém os detalhes técnicos acessíveis sem atrapalhar.', '请按顺序完成这三个步骤。FLUJO 会保留技术细节，但不会让它们妨碍你。'],
  'home.readyHeading': ['What do you want to do?', '¿Qué quieres hacer?', 'Was möchtest du tun?', 'Que voulez-vous faire ?', 'Che cosa vuoi fare?', 'O que você quer fazer?', '你想做什么？'],
  'home.readyIntro': ['Start a chat, or open your agents and AI models from the menu.', 'Empieza un chat o abre tus agentes y modelos de IA desde el menú.', 'Starte einen Chat oder öffne deine Agenten und KI-Modelle über das Menü.', 'Commencez un chat ou ouvrez vos agents et modèles d’IA depuis le menu.', 'Inizia una chat o apri i tuoi agenti e modelli di IA dal menu.', 'Comece um chat ou abra seus agentes e modelos de IA pelo menu.', '开始聊天，或从菜单打开你的智能体和 AI 模型。'],
  'home.openGuide': ['Open setup guide', 'Abrir guía de configuración', 'Einrichtungsassistent öffnen', 'Ouvrir le guide de configuration', 'Apri la guida alla configurazione', 'Abrir guia de configuração', '打开设置指南'],
  'home.dismissCard.ai': ['Dismiss Connect your AI card', 'Descartar la tarjeta Conecta tu IA', 'Karte „Verbinde deine KI“ ausblenden', 'Masquer la carte Connectez votre IA', 'Chiudi la scheda Collega la tua IA', 'Dispensar o cartão Conecte sua IA', '关闭“连接你的 AI”卡片'],
  'home.dismissCard.assistant': ['Dismiss Create an agent card', 'Descartar la tarjeta Crea un agente', 'Karte „Erstelle einen Agenten“ ausblenden', 'Masquer la carte Créez un agent', 'Chiudi la scheda Crea un agente', 'Dispensar o cartão Crie um agente', '关闭“创建智能体”卡片'],
  'home.dismissCard.talk': ['Dismiss Talk to your agent card', 'Descartar la tarjeta Habla con tu agente', 'Karte „Sprich mit deinem Agenten“ ausblenden', 'Masquer la carte Parlez à votre agent', 'Chiudi la scheda Parla con il tuo agente', 'Dispensar o cartão Converse com seu agente', '关闭“与你的智能体对话”卡片'],
  'home.dismissCard.connectedApps': ['Dismiss connected apps notice', 'Descartar el aviso de aplicaciones conectadas', 'Hinweis zu verbundenen Apps ausblenden', 'Masquer l’avis sur les applications connectées', 'Chiudi l’avviso sulle app collegate', 'Dispensar o aviso de aplicativos conectados', '关闭连接应用提示'],
  'home.gettingStarted': ['Getting started', 'Primeros pasos', 'Erste Schritte', 'Bien démarrer', 'Per iniziare', 'Primeiros passos', '开始使用'],
  'home.step': ['Step {number}', 'Paso {number}', 'Schritt {number}', 'Étape {number}', 'Passaggio {number}', 'Etapa {number}', '第 {number} 步'],
  'home.checking': ['Checking…', 'Comprobando…', 'Prüfung…', 'Vérification…', 'Verifica…', 'Verificando…', '正在检查…'],
  'home.saved': ['Saved', 'Guardado', 'Gespeichert', 'Enregistré', 'Salvato', 'Salvo', '已保存'],
  'home.openToCheck': ['Open to check', 'Abrir para comprobar', 'Zum Prüfen öffnen', 'Ouvrir pour vérifier', 'Apri per verificare', 'Abrir para verificar', '打开检查'],
  'home.required': ['Required', 'Obligatorio', 'Erforderlich', 'Requis', 'Obbligatorio', 'Obrigatório', '必需'],
  'home.next': ['Next', 'Siguiente', 'Als Nächstes', 'Suivant', 'Avanti', 'Próximo', '下一步'],
  'home.notStarted': ['Not started', 'Sin empezar', 'Noch nicht begonnen', 'Pas encore commencé', 'Non ancora iniziato', 'Não iniciado', '尚未开始'],
  'home.started': ['Started', 'Iniciado', 'Begonnen', 'Commencé', 'Iniziato', 'Iniciado', '已开始'],
  'home.createdCount.one': ['1 created', '1 creado', '1 erstellt', '1 créé', '1 creato', '1 criado', '已创建 1 个'],
  'home.createdCount.other': ['{count} created', '{count} creados', '{count} erstellt', '{count} créés', '{count} creati', '{count} criados', '已创建 {count} 个'],
  'home.afterAi': ['After AI setup', 'Después de configurar la IA', 'Nach der KI-Einrichtung', 'Après la configuration IA', 'Dopo la configurazione IA', 'Após configurar a IA', '完成 AI 设置后'],
  'home.afterAgent': ['After your first agent', 'Después de tu primer agente', 'Nach deinem ersten Agenten', 'Après votre premier agent', 'Dopo il tuo primo agente', 'Após seu primeiro agente', '创建第一个智能体后'],
  'home.connectAi.title': ['Connect your AI', 'Conecta tu IA', 'Verbinde deine KI', 'Connectez votre IA', 'Collega la tua IA', 'Conecte sua IA', '连接你的 AI'],
  'home.connectAi.description': ['Choose the AI provider and model FLUJO will use. Everything else starts here.', 'Elige el proveedor y el modelo de IA que usará FLUJO. Todo lo demás empieza aquí.', 'Wähle KI-Anbieter und Modell für FLUJO. Alles Weitere beginnt hier.', 'Choisissez le fournisseur et le modèle IA utilisés par FLUJO. Tout commence ici.', 'Scegli il provider e il modello IA che userà FLUJO. Tutto il resto parte da qui.', 'Escolha o provedor e o modelo de IA que o FLUJO usará. Todo o resto começa aqui.', '选择 FLUJO 使用的 AI 提供商和模型。一切从这里开始。'],
  'home.connectAi.savedDescription': ['It is saved, but not tried yet. Test it before you use it.', 'Está guardada, pero aún no se ha probado. Pruébala antes de usarla.', 'Sie ist gespeichert, aber noch nicht ausprobiert. Teste sie, bevor du sie benutzt.', 'Elle est enregistrée, mais pas encore essayée. Testez-la avant de l’utiliser.', 'È salvata, ma non ancora provata. Provala prima di usarla.', 'Ela está salva, mas ainda não foi testada. Teste antes de usar.', '已保存，但尚未测试。使用前请先测试。'],
  'home.connectAi.test': ['Test model', 'Probar modelo', 'Modell testen', 'Tester le modèle', 'Testa modello', 'Testar modelo', '测试模型'],
  'home.connectAi.open': ['Open AI models', 'Abrir modelos de IA', 'KI-Modelle öffnen', 'Ouvrir les modèles d’IA', 'Apri i modelli di IA', 'Abrir modelos de IA', '打开 AI 模型'],
  'home.connectAi.action': ['Connect AI', 'Conectar IA', 'KI verbinden', 'Connecter l’IA', 'Collega IA', 'Conectar IA', '连接 AI'],
  'home.agent.title': ['Create an agent', 'Crea un agente', 'Erstelle einen Agenten', 'Créez un agent', 'Crea un agente', 'Crie um agente', '创建智能体'],
  'home.agent.description': ['Name it and add its job one plain-language step at a time in the simple builder.', 'Ponle un nombre y añade su trabajo paso a paso con lenguaje sencillo en el editor sencillo.', 'Gib ihm einen Namen und beschreibe seine Aufgabe Schritt für Schritt im einfachen Editor.', 'Donnez-lui un nom et décrivez son travail étape par étape dans l’éditeur simple.', 'Dagli un nome e aggiungi il suo compito, un passaggio alla volta, nell’editor semplice.', 'Dê um nome e adicione sua tarefa passo a passo no editor simples.', '为它命名，然后在简单编辑器中用自然语言逐步添加任务。'],
  'home.agent.builtInIncluded': ['FLUJO agent included', 'Agente FLUJO incluido', 'FLUJO-Agent enthalten', 'Agent FLUJO inclus', 'Agente FLUJO incluso', 'Agente FLUJO incluído', '已内置 FLUJO 智能体'],
  'home.agent.another': ['Create another', 'Crear otro', 'Weiteren erstellen', 'En créer un autre', 'Creane un altro', 'Criar outro', '再创建一个'],
  'home.agent.openBuilder': ['Open simple builder', 'Abrir editor sencillo', 'Einfachen Editor öffnen', 'Ouvrir l’éditeur simple', 'Apri editor semplice', 'Abrir editor simples', '打开简单编辑器'],
  'home.agent.connectFirst': ['Connect AI first', 'Conecta la IA primero', 'Zuerst KI verbinden', 'Connectez d’abord l’IA', 'Prima collega l’IA', 'Conecte a IA primeiro', '请先连接 AI'],
  'home.talk.title': ['Talk to your agent', 'Habla con tu agente', 'Sprich mit deinem Agenten', 'Parlez à votre agent', 'Parla con il tuo agente', 'Converse com seu agente', '与你的智能体对话'],
  'home.talk.description': ['Use it in a familiar chat. Return to its recipe whenever you want to improve it.', 'Úsalo en un chat familiar. Vuelve a su receta cuando quieras mejorarlo.', 'Nutze ihn in einem vertrauten Chat. Kehre jederzeit zu seinem Rezept zurück, um ihn zu verbessern.', 'Utilisez-le dans un chat familier. Revenez à sa recette dès que vous souhaitez l’améliorer.', 'Usalo in una chat familiare. Torna alla sua ricetta ogni volta che vuoi migliorarlo.', 'Use-o em um chat familiar. Volte à receita sempre que quiser melhorá-lo.', '在熟悉的聊天界面中使用它。想改进时，随时返回它的配方。'],
  'home.talk.finishAi': ['Finish AI setup first', 'Termina primero la configuración de IA', 'Zuerst KI-Einrichtung abschließen', 'Terminez d’abord la configuration IA', 'Prima completa la configurazione IA', 'Conclua primeiro a configuração de IA', '请先完成 AI 设置'],
  'home.talk.start': ['Start talking', 'Empezar a conversar', 'Chat starten', 'Commencer à discuter', 'Inizia a parlare', 'Começar a conversar', '开始对话'],
  'home.talk.createFirst': ['Create an agent first', 'Crea primero un agente', 'Zuerst Agenten erstellen', 'Créez d’abord un agent', 'Prima crea un agente', 'Crie um agente primeiro', '请先创建智能体'],
  'home.apps.title': ['Connected Apps are optional', 'Las aplicaciones conectadas son opcionales', 'Verbundene Apps sind optional', 'Les applications connectées sont facultatives', 'Le app collegate sono facoltative', 'Aplicativos conectados são opcionais', '连接应用为可选项'],
  'home.apps.description': ['Add files or services only when an agent needs them. A basic agent works with AI setup alone.', 'Añade archivos o servicios solo cuando un agente los necesite. Un agente básico funciona solo con la IA configurada.', 'Füge Dateien oder Dienste nur hinzu, wenn ein Agent sie braucht. Ein einfacher Agent benötigt nur die KI-Einrichtung.', 'Ajoutez des fichiers ou services uniquement lorsqu’un agent en a besoin. Un agent simple fonctionne avec la seule configuration IA.', 'Aggiungi file o servizi solo quando servono a un agente. Un agente di base funziona con la sola configurazione IA.', 'Adicione arquivos ou serviços apenas quando um agente precisar. Um agente básico funciona somente com a configuração de IA.', '仅在智能体需要时添加文件或服务。基础智能体仅需完成 AI 设置即可工作。'],
  'home.trait.private': ['Private on your device', 'Privado en tu dispositivo', 'Privat auf deinem Gerät', 'Privé sur votre appareil', 'Privato sul tuo dispositivo', 'Privado no seu dispositivo', '数据仅存于你的设备'],
  'home.trait.simple': ['Simple mode by default', 'Modo simple de forma predeterminada', 'Standardmäßig einfacher Modus', 'Mode simple par défaut', 'Modalità semplice predefinita', 'Modo simples por padrão', '默认使用简易模式'],
  'home.trait.expert': ['Expert controls when you need them', 'Controles expertos cuando los necesites', 'Expertenfunktionen bei Bedarf', 'Commandes expertes quand vous en avez besoin', 'Controlli avanzati quando servono', 'Controles avançados quando precisar', '需要时提供专家控制'],
  'feedback.title': ['Are you happy with FLUJO?', '¿Estás satisfecho con FLUJO?', 'Bist du mit FLUJO zufrieden?', 'Êtes-vous satisfait de FLUJO ?', 'Sei soddisfatto di FLUJO?', 'Você está satisfeito com o FLUJO?', '你对 FLUJO 满意吗？'],
  'feedback.description': ['Tell us what is working—or what could be better.', 'Cuéntanos qué funciona o qué podría mejorar.', 'Sag uns, was gut funktioniert oder besser sein könnte.', 'Dites-nous ce qui fonctionne ou ce qui pourrait être amélioré.', 'Dicci cosa funziona o cosa potrebbe migliorare.', 'Conte o que está funcionando ou o que poderia melhorar.', '告诉我们哪些方面做得好，或哪些方面可以改进。'],
  'feedback.yes': ['Yes', 'Sí', 'Ja', 'Oui', 'Sì', 'Sim', '是'],
  'feedback.yesAria': ['Yes, I am happy', 'Sí, estoy satisfecho', 'Ja, ich bin zufrieden', 'Oui, je suis satisfait', 'Sì, sono soddisfatto', 'Sim, estou satisfeito', '是的，我很满意'],
  'feedback.no': ['Not really', 'No mucho', 'Nicht wirklich', 'Pas vraiment', 'Non proprio', 'Não muito', '不太满意'],
  'feedback.noAria': ['No, I am not happy', 'No, no estoy satisfecho', 'Nein, ich bin nicht zufrieden', 'Non, je ne suis pas satisfait', 'No, non sono soddisfatto', 'Não, não estou satisfeito', '不，我不太满意'],
  'feedback.placeholder': ['Share your feedback (optional)', 'Comparte tus comentarios (opcional)', 'Teile dein Feedback (optional)', 'Partagez votre avis (facultatif)', 'Condividi il tuo feedback (facoltativo)', 'Compartilhe seu feedback (opcional)', '分享你的反馈（可选）'],
  'feedback.inputAria': ['Feedback', 'Comentarios', 'Feedback', 'Avis', 'Feedback', 'Feedback', '反馈'],
  'feedback.send': ['Send', 'Enviar', 'Senden', 'Envoyer', 'Invia', 'Enviar', '发送'],
  'feedback.sending': ['Sending…', 'Enviando…', 'Wird gesendet…', 'Envoi…', 'Invio…', 'Enviando…', '正在发送…'],
  'feedback.thanks': ['Thanks for helping improve FLUJO.', 'Gracias por ayudar a mejorar FLUJO.', 'Danke, dass du hilfst, FLUJO zu verbessern.', 'Merci de nous aider à améliorer FLUJO.', 'Grazie per averci aiutato a migliorare FLUJO.', 'Obrigado por ajudar a melhorar o FLUJO.', '感谢你帮助改进 FLUJO。'],
  'feedback.submitFailed': ['Could not submit feedback.', 'No se pudieron enviar los comentarios.', 'Feedback konnte nicht gesendet werden.', 'Impossible d’envoyer votre avis.', 'Impossibile inviare il feedback.', 'Não foi possível enviar o feedback.', '无法提交反馈。'],
  'feedback.unavailable': ['The feedback service is temporarily unavailable.', 'El servicio de comentarios no está disponible temporalmente.', 'Der Feedback-Dienst ist vorübergehend nicht verfügbar.', 'Le service d’avis est temporairement indisponible.', 'Il servizio di feedback non è temporaneamente disponibile.', 'O serviço de feedback está temporariamente indisponível.', '反馈服务暂时不可用。'],
  'feedback.openGitHub': ['Open on GitHub', 'Abrir en GitHub', 'Auf GitHub öffnen', 'Ouvrir sur GitHub', 'Apri su GitHub', 'Abrir no GitHub', '在 GitHub 上打开'],
  'feedback.githubFallback': ['You can send it through a pre-filled GitHub issue instead.', 'También puedes enviarlos mediante un reporte de GitHub ya preparado.', 'Du kannst es stattdessen über ein vorausgefülltes GitHub-Ticket senden.', 'Vous pouvez l’envoyer à la place via un ticket GitHub prérempli.', 'Puoi inviarlo tramite una segnalazione GitHub precompilata.', 'Você pode enviar por uma issue do GitHub já preenchida.', '你也可以改用预先填写的 GitHub Issue 发送。'],
  ...globalMessageRows,
  ...sharedMessageRows,
  ...settingsMessageRows,
  ...systemKeyMessageRows,
  ...statisticsMessageRows,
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
  ...chatBoxMessageRows,
  ...chatCardMessageRows,
  ...chatListMessageRows,
  ...chatSetupMessageRows,
  ...aiModelsMessageRows,
  ...chatSlashMessageRows,
  ...ultrateamMessageRows,
  ...docsMessageRows,
  ...validationMessageRows,
  ...ticketsMessageRows,
  ...trashMessageRows,
  ...meetingsMessageRows,
  ...agentPageMessageRows,
  ...agentMemoryMessageRows,
  ...agentSetupMessageRows,
  ...personasMessageRows,
  ...rolesMessageRows,
  ...harnessMessageRows,
  ...projectsMessageRows,
  ...userAccountsMessageRows,
  ...tourMessageRows,
  ...worldMessageRows,
  ...askFlujoMessageRows,
  ...frameMessageRows,
  ...fleetMessageRows,
  ...fleetProblemMessageRows,
  ...fleetReachMessageRows,
  ...fleetIntroductionMessageRows,
  ...machineChangeMessageRows,
  ...fleetInStepMessageRows,
} satisfies Record<string, MessageRow>;

export type TranslationKey = keyof typeof messageRows;
export type MessageCatalog = Record<TranslationKey, string>;
export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
export type PluralTranslationKey = {
  [Key in TranslationKey]: Key extends `${infer Base}.${PluralCategory}` ? Base : never;
}[TranslationKey];

/** Translator guidance for messages whose meaning is not obvious from the key. */
export const messageContexts: Partial<Record<TranslationKey, string>> = {
  'nav.openMenu': 'Open is a verb: reveal the navigation menu.',
  'nav.closeMenu': 'Close is a verb: dismiss the navigation menu.',
  'nav.copyChatLink': 'Copies a shareable URL that reopens the chat conversation currently on screen.',
  'nav.quickActions': 'Title of the bottom-left menu offering a couple of frequent actions.',
  'nav.quickActions.mcpApp': 'Entry that drills into favorited MCP servers, their published apps and the tools linked to them.',
  'nav.quickActions.linkedTools': 'Opens the child menu listing tools associated with one MCP App.',
  'nav.quickActions.openTool': 'Starts or focuses the linked MCP App; it does not invoke the selected tool.',
  'home.openToCheck': 'Status/action inviting the user to open AI settings so FLUJO can check them.',
  'home.afterAi': 'A disabled step becomes available after AI setup is complete.',
  'home.updateReady.one': 'Exactly one change since the installed version.',
  'home.updateReady.other': 'count is the number of changes since the installed version.',
  'language.current': 'Labels the language currently selected for the interface.',
};

const localeOrder: SupportedLocale[] = ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh-CN'];

export const catalogs = Object.fromEntries(
  localeOrder.map((locale, index) => [
    locale,
    Object.fromEntries(
      Object.entries(messageRows).map(([key, row]) => [key, row[index]]),
    ) as MessageCatalog,
  ]),
) as Record<SupportedLocale, MessageCatalog>;
