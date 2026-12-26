/** Why FLUJO cannot open its folders, in the order of the languages of FLUJO's texts: the page says it, and the terminal. */
export const folderProblemTexts = {
  'folders.permission': ['FLUJO may not write in its data folder {folder}. Give FLUJO access to it.', 'FLUJO no puede escribir en su carpeta de datos {folder}. Dale acceso a FLUJO.', 'FLUJO darf nicht in seinen Datenordner {folder} schreiben. Gib FLUJO Zugriff darauf.', 'FLUJO n’a pas le droit d’écrire dans son dossier de données {folder}. Donnez-lui l’accès.', 'FLUJO non può scrivere nella sua cartella dei dati {folder}. Concedi l’accesso a FLUJO.', 'O FLUJO não pode gravar na sua pasta de dados {folder}. Dê acesso ao FLUJO.', 'FLUJO 无法写入其数据文件夹 {folder}。请授予 FLUJO 访问权限。'],
  'folders.full': ['The disk with FLUJO’s data folder {folder} is full. Free some space.', 'El disco con la carpeta de datos de FLUJO {folder} está lleno. Libera espacio.', 'Die Festplatte mit dem Datenordner von FLUJO {folder} ist voll. Gib Speicherplatz frei.', 'Le disque du dossier de données de FLUJO {folder} est plein. Libérez de l’espace.', 'Il disco con la cartella dei dati di FLUJO {folder} è pieno. Libera spazio.', 'O disco com a pasta de dados do FLUJO {folder} está cheio. Libere espaço.', 'FLUJO 数据文件夹 {folder} 所在的磁盘已满。请释放一些空间。'],
  'folders.other': ['FLUJO cannot open its data folder {folder} yet.', 'FLUJO aún no puede abrir su carpeta de datos {folder}.', 'FLUJO kann seinen Datenordner {folder} noch nicht öffnen.', 'FLUJO ne peut pas encore ouvrir son dossier de données {folder}.', 'FLUJO non riesce ancora ad aprire la sua cartella dei dati {folder}.', 'O FLUJO ainda não consegue abrir sua pasta de dados {folder}.', 'FLUJO 暂时无法打开其数据文件夹 {folder}。'],
  'folders.goesOn': ['It keeps trying and goes on by itself as soon as it works.', 'Lo sigue intentando y continúa por sí solo en cuanto funcione.', 'Es versucht es weiter und macht von selbst weiter, sobald es klappt.', 'Il continue d’essayer et reprend tout seul dès que cela fonctionne.', 'Continua a provare e riprende da solo appena funziona.', 'Ele continua tentando e segue sozinho assim que funcionar.', '它会继续尝试，一旦成功便会自动继续。'],
} as const;

/** `reason` is what the computer said, for those who can use it; `command` gives FLUJO its folder back, typed on the computer it runs on. */
export interface FolderProblem {
  kind: 'permission' | 'full' | 'other';
  folder: string;
  reason: string;
  command?: string;
}
