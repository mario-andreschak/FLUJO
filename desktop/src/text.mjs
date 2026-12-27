// The few words the app shows outside FLUJO's own pages, in the languages FLUJO speaks.
const ROWS = {
  // key: [en, es, de, fr, it, pt, zh-CN]
  starting: ['Starting FLUJO …', 'Iniciando FLUJO…', 'FLUJO wird gestartet …', 'Démarrage de FLUJO…', 'Avvio di FLUJO…', 'Iniciando o FLUJO…', '正在启动 FLUJO…'],
  startingSlow: ['The first start can take a few minutes.', 'El primer inicio puede tardar unos minutos.', 'Der erste Start kann ein paar Minuten dauern.', 'Le premier démarrage peut prendre quelques minutes.', 'Il primo avvio può richiedere qualche minuto.', 'A primeira inicialização pode levar alguns minutos.', '首次启动可能需要几分钟。'],
  restarting: ['FLUJO stopped unexpectedly and is starting again …', 'FLUJO se detuvo inesperadamente y se está reiniciando…', 'FLUJO wurde unerwartet beendet und startet neu …', 'FLUJO s’est arrêté de façon inattendue et redémarre…', 'FLUJO si è interrotto inaspettatamente e si sta riavviando…', 'O FLUJO parou inesperadamente e está reiniciando…', 'FLUJO 意外停止，正在重新启动…'],
  failedTitle: ['FLUJO could not start', 'FLUJO no pudo iniciarse', 'FLUJO konnte nicht gestartet werden', 'FLUJO n’a pas pu démarrer', 'Impossibile avviare FLUJO', 'Não foi possível iniciar o FLUJO', 'FLUJO 无法启动'],
  failedDetail: ['Your data is safe. The log says what went wrong.', 'Tus datos están a salvo. El registro indica qué ha fallado.', 'Deine Daten sind sicher. Das Protokoll zeigt, was schiefging.', 'Vos données sont en sécurité. Le journal indique ce qui s’est passé.', 'I tuoi dati sono al sicuro. Il registro indica cosa è andato storto.', 'Seus dados estão seguros. O registro mostra o que deu errado.', '您的数据是安全的。日志中记录了出错原因。'],
  linkToNowhere: ['{link} is a link to {target}, which is not there. Connect that disk or correct the link. Nothing was changed.', '{link} es un enlace a {target}, que no está ahí. Conecta ese disco o corrige el enlace. No se ha cambiado nada.', '{link} ist eine Verknüpfung zu {target}, und dieser Ort ist nicht da. Schließe die Festplatte an oder berichtige die Verknüpfung. Es wurde nichts verändert.', '{link} est un lien vers {target}, qui n’est pas là. Branchez ce disque ou corrigez le lien. Rien n’a été modifié.', '{link} è un collegamento a {target}, che non c’è. Collega quel disco o correggi il collegamento. Non è stato modificato nulla.', '{link} é um link para {target}, que não está lá. Conecte esse disco ou corrija o link. Nada foi alterado.', '{link} 是指向 {target} 的链接，但该位置不存在。请连接该磁盘或更正链接。没有任何内容被更改。'],
  lateTitle: ['FLUJO is taking longer than usual to start', 'FLUJO tarda más de lo habitual en iniciarse', 'FLUJO braucht zum Starten länger als sonst', 'FLUJO met plus de temps que d’habitude à démarrer', 'FLUJO impiega più del solito ad avviarsi', 'O FLUJO está demorando mais que o normal para iniciar', 'FLUJO 启动的时间比平时长'],
  lateDetail: ['It is still starting, and your data is safe. You can wait or try again. The log says what it is doing.', 'Sigue iniciándose y tus datos están a salvo. Puedes esperar o reintentarlo. El registro indica qué está haciendo.', 'Es startet noch, und deine Daten sind sicher. Du kannst warten oder es erneut versuchen. Das Protokoll zeigt, was es gerade tut.', 'Il démarre encore et vos données sont en sécurité. Vous pouvez attendre ou réessayer. Le journal indique ce qu’il fait.', 'Si sta ancora avviando e i tuoi dati sono al sicuro. Puoi aspettare o riprovare. Il registro indica che cosa sta facendo.', 'Ele ainda está iniciando e seus dados estão seguros. Você pode esperar ou tentar novamente. O registro mostra o que ele está fazendo.', '它仍在启动，您的数据是安全的。您可以等待或重试。日志会显示它正在做什么。'],
  unreadableNote: ['FLUJO cannot tell where your data is', 'FLUJO no puede saber dónde están tus datos', 'FLUJO weiß nicht, wo deine Daten liegen', 'FLUJO ne sait pas où se trouvent vos données', 'FLUJO non riesce a capire dove sono i tuoi dati', 'O FLUJO não consegue saber onde estão seus dados', 'FLUJO 无法确定您的数据在哪里'],
  unreadableNoteDetail: ['FLUJO was installed on this computer before, but the file that says where cannot be read: {file}\n\nChoose the folder of that FLUJO to see its chats here. Nothing was changed.', 'FLUJO ya se instaló en este equipo, pero no se puede leer el archivo que indica dónde: {file}\n\nElige la carpeta de ese FLUJO para ver aquí sus chats. No se ha cambiado nada.', 'FLUJO wurde auf diesem Computer schon installiert, aber die Datei, die sagt, wo, lässt sich nicht lesen: {file}\n\nWähle den Ordner dieses FLUJO, um seine Chats hier zu sehen. Nichts wurde geändert.', 'FLUJO a déjà été installé sur cet ordinateur, mais le fichier qui indique où est illisible : {file}\n\nChoisissez le dossier de ce FLUJO pour voir ses chats ici. Rien n’a été modifié.', 'FLUJO è già stato installato su questo computer, ma il file che indica dove non si può leggere: {file}\n\nScegli la cartella di quel FLUJO per vedere qui le sue chat. Nulla è stato modificato.', 'O FLUJO já foi instalado neste computador, mas o arquivo que diz onde não pode ser lido: {file}\n\nEscolha a pasta desse FLUJO para ver os chats dele aqui. Nada foi alterado.', '这台电脑以前安装过 FLUJO，但记录其位置的文件无法读取：{file}\n\n选择那个 FLUJO 的文件夹，即可在这里查看其中的聊天。没有更改任何内容。'],
  noFlujoIn: ['There is no FLUJO in {folder}.', 'No hay ningún FLUJO en {folder}.', 'In {folder} ist kein FLUJO.', 'Il n’y a pas de FLUJO dans {folder}.', 'In {folder} non c’è nessun FLUJO.', 'Não há nenhum FLUJO em {folder}.', '{folder} 中没有 FLUJO。'],
  chooseFolder: ['Choose folder', 'Elegir carpeta', 'Ordner wählen', 'Choisir le dossier', 'Scegli cartella', 'Escolher pasta', '选择文件夹'],
  openWithout: ['Open without it', 'Abrir sin ella', 'Ohne ihn öffnen', 'Ouvrir sans lui', 'Apri senza', 'Abrir sem ela', '不使用它打开'],
  tryAgain: ['Try again', 'Reintentar', 'Erneut versuchen', 'Réessayer', 'Riprova', 'Tentar novamente', '重试'],
  notSavedTitle: ['Not everything is saved yet', 'Aún no está todo guardado', 'Noch ist nicht alles gespeichert', 'Tout n’est pas encore enregistré', 'Non è ancora tutto salvato', 'Ainda não está tudo salvo', '还有内容未保存'],
  notSavedDetail: ['If you wait, FLUJO closes by itself as soon as everything is saved. If you close it now, this is lost.', 'Si esperas, FLUJO se cierra solo en cuanto todo esté guardado. Si lo cierras ahora, esto se pierde.', 'Wenn du wartest, schließt sich FLUJO von selbst, sobald alles gespeichert ist. Wenn du es jetzt schließt, geht das verloren.', 'Si vous attendez, FLUJO se ferme tout seul dès que tout est enregistré. Si vous le fermez maintenant, cela est perdu.', 'Se aspetti, FLUJO si chiude da solo appena tutto è salvato. Se lo chiudi ora, questo va perso.', 'Se você esperar, o FLUJO fecha sozinho assim que tudo estiver salvo. Se fechar agora, isso se perde.', '如果等待，全部保存后 FLUJO 会自动关闭。如果现在关闭，这些内容将会丢失。'],
  wait: ['Wait', 'Esperar', 'Warten', 'Attendre', 'Aspetta', 'Esperar', '等待'],
  closeAnyway: ['Close anyway', 'Cerrar de todos modos', 'Trotzdem schließen', 'Fermer quand même', 'Chiudi comunque', 'Fechar mesmo assim', '仍然关闭'],
  showLog: ['Show log', 'Mostrar registro', 'Protokoll anzeigen', 'Afficher le journal', 'Mostra registro', 'Mostrar registro', '显示日志'],
  quit: ['Quit FLUJO', 'Salir de FLUJO', 'FLUJO beenden', 'Quitter FLUJO', 'Esci da FLUJO', 'Sair do FLUJO', '退出 FLUJO'],
  open: ['Open FLUJO', 'Abrir FLUJO', 'FLUJO öffnen', 'Ouvrir FLUJO', 'Apri FLUJO', 'Abrir o FLUJO', '打开 FLUJO'],
  openInBrowser: ['Open in browser', 'Abrir en el navegador', 'Im Browser öffnen', 'Ouvrir dans le navigateur', 'Apri nel browser', 'Abrir no navegador', '在浏览器中打开'],
  startAtSignIn: ['Start when I sign in', 'Iniciar al iniciar sesión', 'Beim Anmelden starten', 'Démarrer à l’ouverture de session', 'Avvia all’accesso', 'Iniciar ao entrar', '登录时启动'],
  keepRunning: ['Keep running when the window is closed', 'Seguir en ejecución al cerrar la ventana', 'Weiterlaufen, wenn das Fenster geschlossen wird', 'Continuer après la fermeture de la fenêtre', 'Continua quando la finestra è chiusa', 'Continuar ao fechar a janela', '关闭窗口后继续运行'],
  stillRunning: ['FLUJO is still running', 'FLUJO sigue en ejecución', 'FLUJO läuft weiter', 'FLUJO continue de fonctionner', 'FLUJO è ancora in esecuzione', 'O FLUJO continua em execução', 'FLUJO 仍在运行'],
  stillRunningDetail: ['Chats and automations go on. To stop it, choose “Quit FLUJO” in the menu of its icon.', 'Los chats y las automatizaciones continúan. Para detenerlo, elige «Salir de FLUJO» en el menú de su icono.', 'Chats und Automatisierungen laufen weiter. Zum Beenden wähle „FLUJO beenden“ im Menü des Symbols.', 'Les chats et les automatisations continuent. Pour l’arrêter, choisissez « Quitter FLUJO » dans le menu de son icône.', 'Chat e automazioni continuano. Per fermarlo scegli «Esci da FLUJO» nel menu della sua icona.', 'Os chats e as automações continuam. Para parar, escolha “Sair do FLUJO” no menu do ícone.', '聊天和自动化会继续运行。要停止，请在其图标菜单中选择“退出 FLUJO”。'],
  checkForUpdates: ['Check for updates', 'Buscar actualizaciones', 'Nach Updates suchen', 'Rechercher des mises à jour', 'Cerca aggiornamenti', 'Procurar atualizações', '检查更新'],
  upToDate: ['FLUJO {version} is the latest version.', 'FLUJO {version} es la última versión.', 'FLUJO {version} ist die neueste Version.', 'FLUJO {version} est la dernière version.', 'FLUJO {version} è la versione più recente.', 'O FLUJO {version} é a versão mais recente.', 'FLUJO {version} 已是最新版本。'],
  updateCheckFailed: ['Could not check for updates. Try again later.', 'No se pudieron buscar actualizaciones. Inténtalo más tarde.', 'Die Suche nach Updates ist fehlgeschlagen. Versuche es später erneut.', 'Impossible de rechercher des mises à jour. Réessayez plus tard.', 'Impossibile cercare aggiornamenti. Riprova più tardi.', 'Não foi possível procurar atualizações. Tente mais tarde.', '无法检查更新，请稍后重试。'],
  updateDownloading: ['FLUJO {version} is being downloaded.', 'FLUJO {version} se está descargando.', 'FLUJO {version} wird heruntergeladen.', 'FLUJO {version} est en cours de téléchargement.', 'Download di FLUJO {version} in corso.', 'O FLUJO {version} está sendo baixado.', '正在下载 FLUJO {version}。'],
  updateReady: ['Restart to update to {version}', 'Reiniciar para actualizar a {version}', 'Neu starten und auf {version} aktualisieren', 'Redémarrer pour passer à {version}', 'Riavvia per aggiornare a {version}', 'Reiniciar para atualizar para {version}', '重启以更新到 {version}'],
  updateAvailable: ['Download FLUJO {version}', 'Descargar FLUJO {version}', 'FLUJO {version} herunterladen', 'Télécharger FLUJO {version}', 'Scarica FLUJO {version}', 'Baixar o FLUJO {version}', '下载 FLUJO {version}'],
  olderThanInstalled: ['This app has FLUJO {own}, but this computer already uses {installed}.', 'Esta aplicación incluye FLUJO {own}, pero este equipo ya usa {installed}.', 'Diese App enthält FLUJO {own}, aber dieser Computer nutzt bereits {installed}.', 'Cette application contient FLUJO {own}, mais cet ordinateur utilise déjà {installed}.', 'Questa app contiene FLUJO {own}, ma questo computer usa già {installed}.', 'Este aplicativo contém o FLUJO {own}, mas este computador já usa {installed}.', '此应用包含 FLUJO {own}，但这台电脑已在使用 {installed}。'],
  olderThanInstalledDetail: ['An older FLUJO may not read data a newer one saved. Install the latest app, then open it again.', 'Un FLUJO anterior puede no leer los datos de uno más nuevo. Instala la última versión y vuelve a abrirla.', 'Ein älteres FLUJO kann Daten eines neueren eventuell nicht lesen. Installiere die neueste App und öffne sie dann erneut.', 'Un FLUJO plus ancien peut ne pas lire les données d’un plus récent. Installez la dernière version, puis rouvrez-la.', 'Un FLUJO meno recente potrebbe non leggere i dati di uno più nuovo. Installa l’ultima app e riaprila.', 'Um FLUJO mais antigo pode não ler os dados de um mais novo. Instale o aplicativo mais recente e abra-o novamente.', '旧版 FLUJO 可能无法读取新版保存的数据。请安装最新应用后重新打开。'],
  downloadLatest: ['Download the latest app', 'Descargar la última versión', 'Neueste App herunterladen', 'Télécharger la dernière version', 'Scarica l’ultima app', 'Baixar o aplicativo mais recente', '下载最新应用'],
  file: ['File', 'Archivo', 'Datei', 'Fichier', 'File', 'Arquivo', '文件'],
  edit: ['Edit', 'Editar', 'Bearbeiten', 'Édition', 'Modifica', 'Editar', '编辑'],
  view: ['View', 'Ver', 'Ansicht', 'Affichage', 'Visualizza', 'Exibir', '视图'],
  help: ['Help', 'Ayuda', 'Hilfe', 'Aide', 'Aiuto', 'Ajuda', '帮助'],
  guide: ['FLUJO guide', 'Guía de FLUJO', 'FLUJO-Anleitung', 'Guide FLUJO', 'Guida di FLUJO', 'Guia do FLUJO', 'FLUJO 指南'],
  closeWindow: ['Close window', 'Cerrar ventana', 'Fenster schließen', 'Fermer la fenêtre', 'Chiudi finestra', 'Fechar janela', '关闭窗口'],
  undo: ['Undo', 'Deshacer', 'Rückgängig', 'Annuler', 'Annulla', 'Desfazer', '撤销'],
  redo: ['Redo', 'Rehacer', 'Wiederholen', 'Rétablir', 'Ripeti', 'Refazer', '重做'],
  cut: ['Cut', 'Cortar', 'Ausschneiden', 'Couper', 'Taglia', 'Recortar', '剪切'],
  copy: ['Copy', 'Copiar', 'Kopieren', 'Copier', 'Copia', 'Copiar', '复制'],
  paste: ['Paste', 'Pegar', 'Einfügen', 'Coller', 'Incolla', 'Colar', '粘贴'],
  selectAll: ['Select all', 'Seleccionar todo', 'Alles auswählen', 'Tout sélectionner', 'Seleziona tutto', 'Selecionar tudo', '全选'],
  openLink: ['Open link in browser', 'Abrir enlace en el navegador', 'Link im Browser öffnen', 'Ouvrir le lien dans le navigateur', 'Apri link nel browser', 'Abrir link no navegador', '在浏览器中打开链接'],
  copyLink: ['Copy link', 'Copiar enlace', 'Link kopieren', 'Copier le lien', 'Copia link', 'Copiar link', '复制链接'],
  copyImage: ['Copy image', 'Copiar imagen', 'Bild kopieren', 'Copier l’image', 'Copia immagine', 'Copiar imagem', '复制图片'],
  saveImage: ['Save image …', 'Guardar imagen…', 'Bild speichern …', 'Enregistrer l’image…', 'Salva immagine…', 'Salvar imagem…', '保存图片…'],
  reload: ['Reload', 'Recargar', 'Neu laden', 'Recharger', 'Ricarica', 'Recarregar', '重新加载'],
  zoomIn: ['Zoom in', 'Acercar', 'Vergrößern', 'Zoom avant', 'Ingrandisci', 'Ampliar', '放大'],
  zoomOut: ['Zoom out', 'Alejar', 'Verkleinern', 'Zoom arrière', 'Riduci', 'Reduzir', '缩小'],
  actualSize: ['Actual size', 'Tamaño real', 'Originalgröße', 'Taille réelle', 'Dimensioni reali', 'Tamanho real', '实际大小'],
  fullScreen: ['Full screen', 'Pantalla completa', 'Vollbild', 'Plein écran', 'Schermo intero', 'Tela cheia', '全屏'],
  developerTools: ['Developer tools', 'Herramientas de desarrollo', 'Entwicklerwerkzeuge', 'Outils de développement', 'Strumenti di sviluppo', 'Ferramentas do desenvolvedor', '开发者工具'],
};

export const LANGUAGES = ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh'];
export const KEYS = Object.keys(ROWS);
export const rowOf = (key) => ROWS[key];

const languageOf = (/** @type {string} */ locale) => Math.max(0, LANGUAGES.indexOf(String(locale).toLowerCase().split(/[-_]/)[0]));

/** @param {string} locale the system's language, such as de-AT */
export function texts(locale) {
  const language = languageOf(locale);
  return (key, values = {}) => ROWS[key][language].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
}

/** The one of the texts the server sends in every language. @param {string[]} row @param {string} locale */
export const textFor = (row, locale) => row[languageOf(locale)] ?? row[0];
