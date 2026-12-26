import type { MessageRow } from '../schema';

/** The workspaces: which one is open, and what is done with them. Locale order: en, es, de, fr, it, pt, zh. */
export const workspaceMessageRows = {
  'workspace.all': ['Workspaces', 'Espacios de trabajo', 'Arbeitsbereiche', 'Espaces de travail', 'Spazi di lavoro', 'Espaços de trabalho', '工作区'],
  'workspace.selected': ['Current workspace: {workspace}', 'Espacio de trabajo actual: {workspace}', 'Aktueller Arbeitsbereich: {workspace}', 'Espace de travail actuel : {workspace}', 'Spazio di lavoro corrente: {workspace}', 'Espaço de trabalho atual: {workspace}', '当前工作区：{workspace}'],
  'workspace.main': ['Main workspace', 'Espacio principal', 'Hauptbereich', 'Espace principal', 'Spazio principale', 'Espaço principal', '主工作区'],
  'workspace.name': ['Name', 'Nombre', 'Name', 'Nom', 'Nome', 'Nome', '名称'],
  'workspace.name.help': ['You can change it any time. Two workspaces may have the same name.', 'Puedes cambiarlo cuando quieras. Dos espacios pueden tener el mismo nombre.', 'Du kannst ihn jederzeit ändern. Zwei Arbeitsbereiche dürfen gleich heißen.', 'Vous pouvez le changer à tout moment. Deux espaces peuvent porter le même nom.', 'Puoi cambiarlo in qualsiasi momento. Due spazi possono avere lo stesso nome.', 'Você pode mudá-lo quando quiser. Dois espaços podem ter o mesmo nome.', '可以随时更改。两个工作区可以同名。'],
  'workspace.create': ['New workspace', 'Nuevo espacio de trabajo', 'Neuer Arbeitsbereich', 'Nouvel espace de travail', 'Nuovo spazio di lavoro', 'Novo espaço de trabalho', '新建工作区'],
  'workspace.create.action': ['Create', 'Crear', 'Erstellen', 'Créer', 'Crea', 'Criar', '创建'],
  'workspace.edit': ['Name and folders', 'Nombre y carpetas', 'Name und Ordner', 'Nom et dossiers', 'Nome e cartelle', 'Nome e pastas', '名称和文件夹'],
  'workspace.folders': ['Folders', 'Carpetas', 'Ordner', 'Dossiers', 'Cartelle', 'Pastas', '文件夹'],
  'workspace.folders.help': ['Folders your agents work in, anywhere on disk. “Folders apps may use” in Settings decides whether apps are limited to them.', 'Carpetas en las que trabajan tus agentes, en cualquier lugar del disco. «Carpetas que pueden usar las apps» en Ajustes decide si las apps se limitan a ellas.', 'Ordner, in denen deine Agenten arbeiten, irgendwo auf dem Datenträger. „Ordner, die Apps nutzen dürfen“ in den Einstellungen legt fest, ob Apps auf sie beschränkt sind.', 'Dossiers où travaillent tes agents, n’importe où sur le disque. « Dossiers que les apps peuvent utiliser » dans les Paramètres décide si les apps s’y limitent.', 'Cartelle in cui lavorano i tuoi agenti, ovunque sul disco. “Cartelle che le app possono usare” nelle Impostazioni decide se le app si limitano a esse.', 'Pastas onde seus agentes trabalham, em qualquer lugar do disco. “Pastas que os apps podem usar” nas Configurações decide se os apps se limitam a elas.', '智能体工作的文件夹，可位于磁盘任意位置。设置中的“应用可以使用的文件夹”决定应用是否仅限于这些文件夹。'],
  'workspace.folders.newChats': ['New chats', 'Chats nuevos', 'Neue Chats', 'Nouveaux chats', 'Nuove chat', 'Novos chats', '新聊天'],
  'workspace.folders.add': ['Add a folder', 'Añadir una carpeta', 'Ordner hinzufügen', 'Ajouter un dossier', 'Aggiungi una cartella', 'Adicionar uma pasta', '添加文件夹'],
  'workspace.folders.remove': ['Take the folder out', 'Quitar la carpeta', 'Ordner herausnehmen', 'Retirer le dossier', 'Togli la cartella', 'Retirar a pasta', '移除文件夹'],
  'workspace.folders.choose': ['Choose a folder', 'Elegir una carpeta', 'Ordner auswählen', 'Choisir un dossier', 'Scegli una cartella', 'Escolher uma pasta', '选择文件夹'],
  'workspace.delete': ['Delete', 'Eliminar', 'Löschen', 'Supprimer', 'Elimina', 'Excluir', '删除'],
  'workspace.delete.failed': ['The workspace is still there.', 'El espacio de trabajo sigue ahí.', 'Der Arbeitsbereich ist noch da.', 'L’espace de travail est toujours là.', 'Lo spazio di lavoro è ancora lì.', 'O espaço de trabalho ainda está lá.', '工作区还在。'],
  'workspace.gone': ['The workspace “{name}” was deleted.', 'El espacio de trabajo «{name}» se eliminó.', 'Der Arbeitsbereich „{name}“ wurde gelöscht.', 'L’espace de travail « {name} » a été supprimé.', 'Lo spazio di lavoro «{name}» è stato eliminato.', 'O espaço de trabalho “{name}” foi excluído.', '工作区“{name}”已删除。'],
} satisfies Record<string, MessageRow>;
