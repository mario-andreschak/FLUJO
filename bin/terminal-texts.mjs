/** What FLUJO says in the window it was started in. In the order of the languages of FLUJO's pages: en, es, de, fr, it, pt, zh. */
const ROWS = {
  starting: ['FLUJO {version} is starting…', 'FLUJO {version} se está iniciando…', 'FLUJO {version} startet …', 'FLUJO {version} démarre…', 'FLUJO {version} si sta avviando…', 'O FLUJO {version} está iniciando…', 'FLUJO {version} 正在启动…'],
  open: ['Open it in your browser: {url}', 'Ábrelo en tu navegador: {url}', 'Im Browser öffnen: {url}', 'Ouvrez-le dans votre navigateur : {url}', 'Aprilo nel browser: {url}', 'Abra no navegador: {url}', '在浏览器中打开：{url}'],
  data: ['Your data is in {folder}', 'Tus datos están en {folder}', 'Deine Daten liegen in {folder}', 'Vos données se trouvent dans {folder}', 'I tuoi dati sono in {folder}', 'Seus dados ficam em {folder}', '你的数据位于 {folder}'],
  leaveOpen: ['Leave this window open while you use FLUJO. Ctrl+C ends it.', 'Deja esta ventana abierta mientras uses FLUJO. Ctrl+C lo cierra.', 'Lass dieses Fenster offen, solange du FLUJO benutzt. Strg+C beendet es.', 'Laissez cette fenêtre ouverte tant que vous utilisez FLUJO. Ctrl+C le ferme.', 'Lascia aperta questa finestra mentre usi FLUJO. Ctrl+C lo chiude.', 'Deixe esta janela aberta enquanto usa o FLUJO. Ctrl+C encerra.', '使用 FLUJO 时请保持此窗口打开。按 Ctrl+C 结束。'],
  newerVersion: ['FLUJO {version} is there.', 'Ya está FLUJO {version}.', 'FLUJO {version} ist da.', 'FLUJO {version} est là.', 'È uscito FLUJO {version}.', 'Chegou o FLUJO {version}.', 'FLUJO {version} 已发布。'],
  newerChanges: ['Newer changes for FLUJO: {count}.', 'Cambios más nuevos para FLUJO: {count}.', 'Neue Änderungen für FLUJO: {count}.', 'Changements plus récents pour FLUJO : {count}.', 'Modifiche più recenti per FLUJO: {count}.', 'Mudanças mais novas para o FLUJO: {count}.', 'FLUJO 有新更改：{count} 项。'],
  renewOnPage: ['Renew it on the start page, or with: {command}', 'Actualízalo en la página de inicio o con: {command}', 'Erneuere es auf der Startseite oder mit: {command}', 'Renouvelez-le sur la page d’accueil ou avec : {command}', 'Rinnovalo nella pagina iniziale oppure con: {command}', 'Atualize na página inicial ou com: {command}', '在起始页更新，或使用：{command}'],
  renewWith: ['Renew it with: {command}', 'Actualízalo con: {command}', 'Erneuere es mit: {command}', 'Renouvelez-le avec : {command}', 'Rinnovalo con: {command}', 'Atualize com: {command}', '更新命令：{command}'],
  closesOnceSaved: ['FLUJO closes by itself once this is saved. Press Ctrl+C again to close it now and lose this.', 'FLUJO se cierra solo en cuanto esto esté guardado. Pulsa Ctrl+C otra vez para cerrarlo ahora y perderlo.', 'FLUJO schließt sich selbst, sobald das gespeichert ist. Drücke noch einmal Strg+C, um es jetzt zu schließen und das zu verlieren.', 'FLUJO se ferme tout seul dès que c’est enregistré. Appuyez encore sur Ctrl+C pour le fermer maintenant et perdre cela.', 'FLUJO si chiude da solo appena questo è salvato. Premi di nuovo Ctrl+C per chiuderlo subito e perderlo.', 'O FLUJO fecha sozinho assim que isso for salvo. Pressione Ctrl+C de novo para fechar agora e perder isso.', '保存完成后 FLUJO 会自动关闭。再按一次 Ctrl+C 可立即关闭，但这些内容会丢失。'],
  closing: ['FLUJO is closing and saves what is open…', 'FLUJO se está cerrando y guarda lo que está abierto…', 'FLUJO wird beendet und speichert, was offen ist …', 'FLUJO se ferme et enregistre ce qui est ouvert…', 'FLUJO si sta chiudendo e salva ciò che è aperto…', 'O FLUJO está fechando e salva o que está aberto…', 'FLUJO 正在关闭并保存未保存的内容…'],
  closed: ['FLUJO is closed.', 'FLUJO está cerrado.', 'FLUJO ist beendet.', 'FLUJO est fermé.', 'FLUJO è chiuso.', 'O FLUJO está fechado.', 'FLUJO 已关闭。'],
};

const LANGUAGES = ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh'];

/** The place of the computer's language in such a row. */
export const languageOfComputer = () => Math.max(0, LANGUAGES.indexOf(Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0]));

/** @param {keyof typeof ROWS} key @param {Record<string, string | number>} [values] */
export const terminalText = (key, values = {}) => ROWS[key][languageOfComputer()].replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
